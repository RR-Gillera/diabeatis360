package expo.modules.familysms

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.telephony.SmsManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

// Sends ONE text message from the patient's own SIM, in the background, and reports whether Android actually sent it
// (DECISIONS.md D45, amended 2026-12-02: the family alert is texted from the patient's phone, free for the team).
// Android's own SmsManager does the sending; this module only adds the "did it go out?" answer, which Android delivers
// as a broadcast to a one-time PendingIntent. The app asks for the SEND_SMS permission itself (features/family).
//
// Results (strings, so JavaScript can show the right message):
//   "sent"           every part of the message was handed to the mobile network
//   "failed"         the network refused it (no load, no signal, airplane mode, a bad number)
//   "no-permission"  the person has not allowed Diabeatis360 to send SMS
//   "no-telephony"   this device cannot send SMS at all (a tablet with no SIM, an emulator without telephony)
//   "timeout"        Android gave no answer within 30 seconds
class FamilySmsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FamilySms")

    AsyncFunction("send") { phone: String, message: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve("failed")
        return@AsyncFunction
      }
      if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) {
        promise.resolve("no-telephony")
        return@AsyncFunction
      }
      if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
        promise.resolve("no-permission")
        return@AsyncFunction
      }

      val smsManager: SmsManager =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) context.getSystemService(SmsManager::class.java)
        else @Suppress("DEPRECATION") SmsManager.getDefault()

      // A long message is split into parts; Android reports each part separately. The app keeps the alert to one part.
      val parts = smsManager.divideMessage(message)
      val action = "expo.modules.familysms.SENT." + UUID.randomUUID().toString()
      val handler = Handler(Looper.getMainLooper())
      var answered = 0
      var allSent = true
      var finished = false

      lateinit var receiver: BroadcastReceiver
      fun finish(result: String) {
        if (finished) return
        finished = true
        handler.removeCallbacksAndMessages(null)
        try { context.unregisterReceiver(receiver) } catch (_: Exception) {}
        promise.resolve(result)
      }

      receiver = object : BroadcastReceiver() {
        override fun onReceive(receiverContext: Context?, intent: Intent?) {
          if (resultCode != Activity.RESULT_OK) allSent = false
          answered += 1
          if (answered >= parts.size) finish(if (allSent) "sent" else "failed")
        }
      }

      val filter = IntentFilter(action)
      // Only this app can trigger the receiver: the PendingIntents below are this app's own.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        context.registerReceiver(receiver, filter)
      }

      val sentIntents = ArrayList<PendingIntent>()
      for (index in parts.indices) {
        val intent = Intent(action).setPackage(context.packageName)
        sentIntents.add(PendingIntent.getBroadcast(context, index, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT))
      }

      handler.postDelayed({ finish("timeout") }, 30_000)

      try {
        if (parts.size == 1) {
          smsManager.sendTextMessage(phone, null, message, sentIntents[0], null)
        } else {
          smsManager.sendMultipartTextMessage(phone, null, parts, sentIntents, null)
        }
      } catch (error: Exception) {
        finish("failed")
      }
    }
  }
}
