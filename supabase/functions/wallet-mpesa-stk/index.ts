
import {
  adminDb,
  authenticatedUser,
  cors,
  env,
  fail,
  json,
  asInt,
  phone254,
  mpesaToken,
  roundMoney,
} from "../_shared/wallet.ts";

Deno.serve(async (req) => {
  const pre = cors(req);
  if (pre) return pre;

  if (req.method !== "POST") {
    return fail("POST required", 405);
  }

  let orderId: string | null = null;
  let db: ReturnType<typeof adminDb> | null = null;

  try {
    // 1. Authenticate member
    const user = await authenticatedUser(req);

    const body = await req.json();

    // 2. Validate purchase
    const coins = asInt(body.coins);

    if (!Number.isSafeInteger(coins) || coins <= 0) {
      throw new Error("Invalid Buddy Coins purchase amount.");
    }

    const phone = phone254(body.phone);

    // 3. Exchange rate
    const rate = Number(env("BUDDY_KES_PER_COIN"));

    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(
        "BUDDY_KES_PER_COIN must be a positive configured value.",
      );
    }

    // 4. Calculate transaction charges
    const originalBaseAmount = roundMoney(coins * rate);

    if (
      !Number.isFinite(originalBaseAmount) ||
      originalBaseAmount <= 0
    ) {
      throw new Error("Invalid Buddy Coins cash value.");
    }

    /*
     * M-Pesa requires whole KES amounts.
     * Find the smallest whole-shilling amount that covers
     * the original base amount plus the 10% transaction fee.
     */
    const targetAmount = Math.ceil(
      originalBaseAmount * 1.10 - 0.0000001,
    );

    /*
     * Calculate a base amount whose 10% fee and total
     * satisfy the existing database constraints.
     *
     * fee_cash_amount = ROUND(base_cash_amount * 0.10, 2)
     * cash_amount = base_cash_amount + fee_cash_amount
     */

    let baseAmount = roundMoney(
      targetAmount / 1.10,
    );

    let feeAmount = roundMoney(
      baseAmount * 0.10,
    );

    let amount = roundMoney(
      baseAmount + feeAmount,
    );

    // Adjust rounding until the payment equals the target.
    for (let i = 0; i < 10; i++) {
      if (Math.abs(amount - targetAmount) < 0.001) {
        break;
      }

      baseAmount = roundMoney(baseAmount + 0.01);

      feeAmount = roundMoney(
        baseAmount * 0.10,
      );

      amount = roundMoney(
        baseAmount + feeAmount,
      );
    }

    // Final database constraint validation
    if (
      feeAmount !== roundMoney(baseAmount * 0.10) ||
      amount !== roundMoney(baseAmount + feeAmount)
    ) {
      throw new Error(
        "Unable to calculate a valid Buddy Wallet transaction fee.",
      );
    }

    // Ensure M-Pesa receives a whole KES amount.
    if (
      Math.abs(amount - Math.round(amount)) > 0.001
    ) {
      throw new Error(
        "M-Pesa payment amount must be a whole KES amount.",
      );
    }

    amount = Math.round(amount);

    if (amount < 1 || amount > 150000) {
      throw new Error(
        "M-Pesa amount must be between KES 1 and KES 150,000.",
      );
    }

    // 5. Validate M-Pesa configuration
    const shortcode = env("MPESA_SHORTCODE");
    const passkey = env("MPESA_PASSKEY");

    const callbackBase = env("MPESA_CALLBACK_URL");
    const callbackToken = env("MPESA_CALLBACK_TOKEN");

    if (!shortcode || !passkey) {
      throw new Error("M-Pesa shortcode or passkey is missing.");
    }

    if (!callbackToken || callbackToken.length < 32) {
      throw new Error(
        "M-Pesa callback authentication token is missing or too short.",
      );
    }

    if (!callbackBase) {
      throw new Error("M-Pesa callback URL is missing.");
    }

    // 6. Validate callback URL
    const callback = new URL(callbackBase);

    if (callback.protocol !== "https:") {
      throw new Error("M-Pesa callback must use HTTPS.");
    }

    if (
      /mpesa|safaricom|sql/i.test(callback.hostname + callback.pathname)
    ) {
      throw new Error(
        "The callback URL contains a prohibited keyword.",
      );
    }

    if (
      callback.pathname !==
      "/functions/v1/wallet-payment-callback"
    ) {
      throw new Error("Incorrect Buddy payment callback endpoint.");
    }

    callback.searchParams.set("token", callbackToken);

    const callbackUrl = callback.toString();

    // 7. Create pending payment order
    db = adminDb();

    const idempotencyKey = crypto.randomUUID();

    const { data: order, error: insertError } = await db
      .from("wallet_payment_orders")
      .insert({
        user_id: user.id,
        provider: "mpesa",
        currency: "KES",
        cash_amount: amount,
        base_cash_amount: baseAmount,
        fee_cash_amount: feeAmount,
        coins: coins,
        idempotency_key: idempotencyKey,
        status: "pending",
        provider_payload: {
          phone_last4: phone.slice(-4),
          callback_version: 2,
          original_base_amount: originalBaseAmount,
          fee_rate: 0.10,
          exchange_rate: rate,
        },
      })
      .select("id")
      .single();

    if (insertError) {
      console.error(
        "Buddy payment order creation failed:",
        insertError,
      );

      throw new Error(
        "Unable to create M-Pesa payment order.",
      );
    }

    orderId = order.id;

    // 8. Obtain Safaricom access token
    const { token, host } = await mpesaToken();

    // 9. Generate timestamp
    const now = new Date(
      Date.now() + 3 * 60 * 60 * 1000,
    );

    const timestamp = now
      .toISOString()
      .replace(/[-:TZ.]/g, "")
      .slice(0, 14);

    // 10. Generate password
    const password = btoa(
      `${shortcode}${passkey}${timestamp}`,
    );

    // 11. Prepare STK Push payload
    const payload = {
      BusinessShortCode: shortcode,

      Password: password,

      Timestamp: timestamp,

      TransactionType:
        Deno.env.get("MPESA_TRANSACTION_TYPE") ??
        "CustomerPayBillOnline",

      Amount: amount,

      PartyA: phone,

      PartyB: shortcode,

      PhoneNumber: phone,

      CallBackURL: callbackUrl,

      AccountReference: `BDY${order.id.slice(0, 9)}`,

      TransactionDesc: "Buddy coins purchase",
    };

    // 12. Send STK Push request
    const response = await fetch(
      `${host}/mpesa/stkpush/v1/processrequest`,
      {
        method: "POST",

        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },

        body: JSON.stringify(payload),

        signal: AbortSignal.timeout(30000),
      },
    );

    const responseText = await response.text();

    let result: Record<string, unknown>;

    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error(
        "Invalid response received from M-Pesa.",
      );
    }

    if (
      !response.ok ||
      String(result.ResponseCode ?? "") !== "0"
    ) {
      console.error(
        "Safaricom STK Push error:",
        result,
      );

      throw new Error(
        String(
          result.errorMessage ||
          result.ResponseDescription ||
          result.error ||
          "M-Pesa STK Push request failed.",
        ),
      );
    }

    // 13. Save Safaricom transaction identifiers
    const merchantRequestId = result.MerchantRequestID;
    const checkoutRequestId = result.CheckoutRequestID;

    if (
      typeof merchantRequestId !== "string" ||
      typeof checkoutRequestId !== "string"
    ) {
      throw new Error(
        "M-Pesa response is missing transaction identifiers.",
      );
    }

    const { error: updateError } = await db
      .from("wallet_payment_orders")
      .update({
        merchant_request_id: merchantRequestId,

        checkout_request_id: checkoutRequestId,

        provider_payload: {
          phone_last4: phone.slice(-4),
          callback_version: 2,
          original_base_amount: originalBaseAmount,
          fee_rate: 0.10,
          exchange_rate: rate,
          response: result,
        },

        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .eq("status", "pending");

    if (updateError) {
      console.error(
        "Failed to save M-Pesa transaction identifiers:",
        updateError,
      );

      throw new Error(
        "M-Pesa prompt was sent, but transaction details could not be saved. Contact Buddy support before retrying.",
      );
    }

    // 14. Return successful response
    return json({
      ok: true,

      orderId: order.id,

      checkoutRequestId: checkoutRequestId,

      merchantRequestId: merchantRequestId,

      coins: coins,

      amount: amount,

      baseAmount: baseAmount,

      feeAmount: feeAmount,

      currency: "KES",

      feePercentage: 10,

      status: "pending",

      message:
        `M-Pesa payment prompt sent for KES ${amount}. ` +
        `Transaction fee: KES ${feeAmount}. ` +
        `You will receive ${coins} Buddy Coins after payment confirmation.`,
    });

  } catch (e) {
    console.error("Buddy M-Pesa STK error:", e);

    /*
     * Do not automatically mark an order failed when
     * Safaricom may already have accepted the request.
     * Preserve pending orders for callback reconciliation.
     */

    if (orderId && db) {
      const message =
        e instanceof Error
          ? e.message
          : "Unable to initiate M-Pesa payment.";

      try {
        await db
          .from("wallet_payment_orders")
          .update({
            provider_payload: {
              error: message,
              failure_stage: "stk_initiation",
              callback_version: 2,
            },

            updated_at: new Date().toISOString(),
          })
          .eq("id", orderId)
          .eq("status", "pending");

      } catch (updateError) {
        console.error(
          "Failed to update payment order:",
          updateError,
        );
      }
    }

    return fail(
      e instanceof Error
        ? e.message
        : "Unable to initiate M-Pesa payment.",
    );
  }
});
