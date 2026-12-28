import {
  adminDb,
  env,
} from "../_shared/wallet.ts";

function response(
  message: string,
  status = 200,
) {
  return new Response(
    JSON.stringify({
      ResultCode: status === 200 ? 0 : 1,
      ResultDesc: message,
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
      },
    },
  );
}

// Constant-time token comparison
function secureCompare(a: string, b: string): boolean {
  const encoder = new TextEncoder();

  const aa = encoder.encode(a);
  const bb = encoder.encode(b);

  if (aa.length !== bb.length) return false;

  let result = 0;

  for (let i = 0; i < aa.length; i++) {
    result |= aa[i] ^ bb[i];
  }

  return result === 0;
}

// Extract M-Pesa callback metadata
function getMetadata(items: any[]) {
  const result: Record<string, any> = {};

  for (const item of items ?? []) {
    if (item.Name) {
      result[item.Name] = item.Value;
    }
  }

  return result;
}

Deno.serve(async (req) => {

  if (req.method !== "POST") {
    return response("POST required", 405);
  }

  try {

    // 1. Authenticate Safaricom callback
    const callbackToken = env("MPESA_CALLBACK_TOKEN");

    const url = new URL(req.url);

    const receivedToken =
      url.searchParams.get("token") ?? "";

    if (
      !callbackToken ||
      !secureCompare(callbackToken, receivedToken)
    ) {
      console.error("Invalid payment callback authentication.");

      return response("Unauthorized callback", 401);
    }

    // 2. Read callback payload
    const payload = await req.json();

    const stkCallback =
      payload?.Body?.stkCallback;

    if (!stkCallback) {
      console.error("Invalid M-Pesa callback structure.");

      return response("Invalid callback payload");
    }

    const checkoutRequestId =
      stkCallback.CheckoutRequestID;

    const merchantRequestId =
      stkCallback.MerchantRequestID;

    const resultCode =
      Number(stkCallback.ResultCode);

    const resultDescription =
      stkCallback.ResultDesc ?? "";

    if (!checkoutRequestId || !merchantRequestId) {
      return response("Missing transaction identifiers");
    }

    // 3. Connect to database
    const db = adminDb();

    // 4. Find corresponding payment order
    const { data: order, error: orderError } = await db
      .from("wallet_payment_orders")
      .select("*")
      .eq("provider", "mpesa")
      .eq("checkout_request_id", checkoutRequestId)
      .maybeSingle();

    if (orderError) {
      throw orderError;
    }

    if (!order) {
      console.error(
        "No matching payment order:",
        checkoutRequestId,
      );

      return response("Payment order not found");
    }

    // 5. Verify merchant request ID
    if (
      order.merchant_request_id !== merchantRequestId
    ) {
      console.error("Merchant request ID mismatch.");

      return response("Transaction verification failed");
    }

    // 6. Protect against duplicate callbacks
    if (order.status === "paid") {
      console.log(
        "Duplicate successful callback ignored:",
        checkoutRequestId,
      );

      return response("Transaction already processed");
    }

    if (order.status !== "pending") {
      return response("Transaction is not pending");
    }

    // 7. Handle unsuccessful payments
    if (resultCode !== 0) {

      const { error: updateError } = await db
        .from("wallet_payment_orders")
        .update({
          status: "failed",

          provider_payload: {
            callback: payload,
            failure_description: resultDescription,
            result_code: resultCode,
          },

          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .eq("status", "pending");

      if (updateError) throw updateError;

      console.log(
        "M-Pesa payment failed:",
        resultDescription,
      );

      return response("Payment unsuccessful");
    }

    // 8. Extract successful transaction metadata
    const metadata = getMetadata(
      stkCallback.CallbackMetadata?.Item ?? [],
    );

    const receipt = metadata.MpesaReceiptNumber;

    const amount = Number(metadata.Amount);

    const phone = String(
      metadata.PhoneNumber ?? "",
    );

    if (!receipt) {
      return response("Missing M-Pesa receipt number");
    }

    // 9. Validate payment amount
    if (
      !Number.isFinite(amount) ||
      amount !== Number(order.cash_amount)
    ) {
      console.error("Payment amount mismatch.");

      return response("Payment amount verification failed");
    }

    // 10. Validate phone number
    if (!/^254[71]\d{8}$/.test(phone)) {
      return response("Invalid payment phone number");
    }

    const storedLast4 =
      order.provider_payload?.phone_last4;

    if (
      storedLast4 &&
      storedLast4 !== phone.slice(-4)
    ) {
      console.error("Phone number mismatch.");

      return response("Payment phone verification failed");
    }

    // 11. Validate Buddy Coins
    const coins = Number(order.coins);

    if (
      !Number.isSafeInteger(coins) ||
      coins <= 0
    ) {
      return response("Invalid Buddy Coins amount");
    }

    // 12. Verify payment order is still pending
    // The database RPC must perform the final atomic
    // locking and duplicate receipt checks.

    const { data: creditResult, error: creditError } =
      await db.rpc(
        "buddy_wallet_credit_payment",
        {
          p_order_id: order.id,

          p_provider_reference: receipt,

          p_payload: {
            provider: "mpesa",

            receipt: receipt,

            checkout_request_id: checkoutRequestId,

            merchant_request_id: merchantRequestId,

            amount: amount,

            phone_last4: phone.slice(-4),

            callback_result_code: resultCode,

            callback_description: resultDescription,
          },
        },
      );

    if (creditError) {
      console.error(
        "Buddy wallet credit RPC failed:",
        creditError,
      );

      throw creditError;
    }

    // 13. Confirm wallet credit
    console.log(
      "Buddy wallet payment processed:",
      {
        orderId: order.id,
        receipt,
        coins,
      },
    );

    return response(
      "Payment successfully processed",
    );

  } catch (error) {

    console.error(
      "Buddy payment callback error:",
      error,
    );

    return response(
      "Payment callback processing failed",
    );
  }
});