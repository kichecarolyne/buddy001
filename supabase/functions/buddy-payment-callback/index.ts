import {
  adminDb,
  env,
  json
} from '../_shared/wallet.ts';

/* =========================================================
   BUDDY WALLET - M-PESA CALLBACK

   Responsibilities:
   1. Receive Safaricom STK callbacks.
   2. Authenticate callback using a secret token.
   3. Identify the correct payment order.
   4. Verify payment details.
   5. Record failed payments.
   6. Credit Buddy Coins after successful verification.
   7. Prevent duplicate payment processing.

========================================================= */

Deno.serve(async (req: Request) => {

  /* =======================================================
     1. HANDLE REQUEST METHOD
  ======================================================= */

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204
    });
  }

  if (req.method !== 'POST') {
    return json({
      ResultCode: 1,
      ResultDesc: 'POST required'
    }, 405);
  }

  try {

    /* =====================================================
       2. VERIFY CALLBACK SECURITY TOKEN
    ===================================================== */

    const url = new URL(req.url);

    const suppliedToken =
      url.searchParams.get('token');

    const expectedToken =
      env('MPESA_CALLBACK_TOKEN');

    if (
      !suppliedToken ||
      suppliedToken !== expectedToken
    ) {
      console.error(
        'Unauthorized M-Pesa callback received.'
      );

      return json({
        ResultCode: 1,
        ResultDesc: 'Unauthorized callback'
      }, 401);
    }

    /* =====================================================
       3. READ SAFARICOM CALLBACK
    ===================================================== */

    const body = await req.json();

    const callback = body?.Body?.stkCallback;

    if (!callback) {
      return json({
        ResultCode: 1,
        ResultDesc: 'Invalid callback structure'
      }, 400);
    }

    const checkoutRequestId =
      String(callback.CheckoutRequestID ?? '');

    const merchantRequestId =
      String(callback.MerchantRequestID ?? '');

    if (!checkoutRequestId) {
      return json({
        ResultCode: 1,
        ResultDesc: 'Missing CheckoutRequestID'
      }, 400);
    }

    /* =====================================================
       4. CONNECT TO SUPABASE
    ===================================================== */

    const db = adminDb();

    /* =====================================================
       5. FIND THE ORIGINAL PAYMENT ORDER
    ===================================================== */

    const {
      data: order,
      error: orderError
    } = await db
      .from('wallet_payment_orders')
      .select(`
        id,
        user_id,
        provider,
        status,
        currency,
        cash_amount,
        coins,
        provider_payload,
        checkout_request_id,
        merchant_request_id
      `)
      .eq('provider', 'mpesa')
      .eq(
        'checkout_request_id',
        checkoutRequestId
      )
      .maybeSingle();

    if (orderError) {
      throw orderError;
    }

    if (!order) {

      console.error(
        'M-Pesa callback has no matching payment order:',
        checkoutRequestId
      );

      // Acknowledge unmatched callbacks without crediting.
      return json({
        ResultCode: 0,
        ResultDesc: 'Callback acknowledged; no matching order'
      });
    }

    /* =====================================================
       6. VERIFY ORDER IDENTIFIERS
    ===================================================== */

    if (
      order.merchant_request_id &&
      order.merchant_request_id !== merchantRequestId
    ) {
      throw new Error(
        'MerchantRequestID does not match the payment order.'
      );
    }

    /* =====================================================
       7. PREVENT DUPLICATE PROCESSING
    ===================================================== */

    if (order.status === 'paid') {
      return json({
        ResultCode: 0,
        ResultDesc: 'Payment already processed'
      });
    }

    if (order.status !== 'pending') {
      return json({
        ResultCode: 0,
        ResultDesc: 'Payment order is not pending'
      });
    }

    /* =====================================================
       8. HANDLE FAILED OR CANCELLED PAYMENTS
    ===================================================== */

    const resultCode = Number(callback.ResultCode);

    if (!Number.isInteger(resultCode)) {
      throw new Error(
        'Invalid M-Pesa payment result code.'
      );
    }

    if (resultCode !== 0) {

      const {
        error: failureError
      } = await db
        .from('wallet_payment_orders')
        .update({
          status: 'failed',

          provider_payload: {
            ...(
              order.provider_payload &&
              typeof order.provider_payload === 'object'
                ? order.provider_payload
                : {}
            ),

            callback: body,
            failure_result_code: resultCode,
            failure_description:
              callback.ResultDesc ?? 'Payment unsuccessful'
          },

          updated_at: new Date().toISOString()
        })
        .eq('id', order.id)
        .eq('status', 'pending');

      if (failureError) {
        throw failureError;
      }

      console.log(
        'Buddy M-Pesa payment failed:',
        {
          orderId: order.id,
          resultCode,
          description: callback.ResultDesc
        }
      );

      return json({
        ResultCode: 0,
        ResultDesc: 'Payment failure recorded'
      });
    }

    /* =====================================================
       9. EXTRACT SUCCESSFUL PAYMENT DETAILS
    ===================================================== */

    const items =
      callback.CallbackMetadata?.Item ?? [];

    const metadata: Record<string, unknown> = {};

    for (const item of items) {
      if (item?.Name) {
        metadata[item.Name] = item.Value;
      }
    }

    const paidAmount =
      Number(metadata.Amount);

    const receipt =
      String(
        metadata.MpesaReceiptNumber ?? ''
      ).trim();

    const callbackPhone =
      String(
        metadata.PhoneNumber ?? ''
      );

    const expectedLast4 =
      String(
        order.provider_payload?.phone_last4 ?? ''
      );

    /* =====================================================
       10. VERIFY PAYMENT AMOUNT
    ===================================================== */

    if (order.currency !== 'KES') {
      throw new Error(
        'Payment currency does not match KES.'
      );
    }

    if (
      !Number.isFinite(paidAmount) ||
      paidAmount <= 0
    ) {
      throw new Error(
        'Invalid M-Pesa payment amount.'
      );
    }

    const expectedAmount =
      Math.ceil(Number(order.cash_amount));

    if (paidAmount !== expectedAmount) {
      throw new Error(
        `Payment amount mismatch. Expected KES ${expectedAmount}, received KES ${paidAmount}.`
      );
    }

    /* =====================================================
       11. VERIFY M-PESA RECEIPT
    ===================================================== */

    if (!receipt) {
      throw new Error(
        'M-Pesa receipt number is missing.'
      );
    }

    /* =====================================================
       12. VERIFY PHONE NUMBER
    ===================================================== */

    if (
      !/^254[71]\d{8}$/.test(callbackPhone)
    ) {
      throw new Error(
        'Invalid phone number in M-Pesa callback.'
      );
    }

    if (
      !expectedLast4 ||
      callbackPhone.slice(-4) !== expectedLast4
    ) {
      throw new Error(
        'Payment phone number does not match the original request.'
      );
    }

    /* =====================================================
       13. VERIFY COIN AMOUNT
    ===================================================== */

    const coins = Number(order.coins);

    if (
      !Number.isSafeInteger(coins) ||
      coins <= 0
    ) {
      throw new Error(
        'Invalid Buddy Coin amount on payment order.'
      );
    }

    /* =====================================================
       14. CREDIT BUDDY COINS

       IMPORTANT:
       The database RPC must:
       - Lock the payment order.
       - Verify that it is still pending.
       - Reject reused M-Pesa receipt references.
       - Credit coins exactly once.
       - Record transaction fees.
       - Mark the order paid atomically.

    ===================================================== */

    const {
      data: creditResult,
      error: creditError
    } = await db.rpc(
      'buddy_wallet_credit_payment',
      {
        p_order_id: order.id,

        p_provider_reference: receipt,

        p_payload: {
          callback: body,
          verified_amount: paidAmount,
          verified_phone_last4:
            callbackPhone.slice(-4),
          checkout_request_id:
            checkoutRequestId,
          merchant_request_id:
            merchantRequestId
        }
      }
    );

    if (creditError) {

      console.error(
        'Buddy wallet crediting failed:',
        creditError
      );

      throw creditError;
    }

    /* =====================================================
       15. LOG SUCCESSFUL PAYMENT
    ===================================================== */

    console.log(
      'Buddy M-Pesa payment processed:',
      {
        orderId: order.id,
        userId: order.user_id,
        receipt,
        coins,
        amount: paidAmount,
        creditResult
      }
    );

    /* =====================================================
       16. ACKNOWLEDGE SAFARICOM
    ===================================================== */

    return json({
      ResultCode: 0,
      ResultDesc: 'Payment processed successfully'
    });

  } catch (error) {

    console.error(
      'Buddy M-Pesa callback processing error:',
      error
    );

    // Do not disclose internal database errors to Safaricom.
    // Check Supabase Edge Function logs for the actual error.

    return json({
      ResultCode: 1,
      ResultDesc: 'Payment processing failed'
    }, 500);

  }

});