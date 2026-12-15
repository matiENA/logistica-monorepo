package com.transer.baseqr

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class BaseQrFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        saveFcmToken(applicationContext, token)
        onTokenRefreshed?.invoke(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        ensureNotificationChannel(applicationContext)

        val data = message.data
        val title = message.notification?.title
            ?: data["title"]
            ?: "Nueva asignación · Base QR"
        val body = message.notification?.body
            ?: data["body"]
            ?: "Tenés una unidad asignada en Pendientes."
        val bodyLong = data["bodyLong"]?.takeIf { it.isNotBlank() } ?: body
        val targetTab = data["tab"]?.takeIf { it.isNotBlank() } ?: "pendientes"
        val focusHoldId = data["holdId"]?.takeIf { it.isNotBlank() }.orEmpty()

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_NAV_TAB, targetTab)
            if (focusHoldId.isNotEmpty()) {
                putExtra(EXTRA_FOCUS_HOLD, focusHoldId)
            }
        }

        val dedupeSeed = focusHoldId.ifEmpty {
            data["circuitoId"]?.takeIf { it.isNotBlank() } ?: "$targetTab:$title:$body"
        }
        val requestCode = dedupeSeed.hashCode()
        val pendingIntent = PendingIntent.getActivity(
            this,
            requestCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_baseqr)
            .setColor(ContextCompat.getColor(this, R.color.baseqr_notification))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bodyLong))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        val notificationTag = focusHoldId.takeIf { it.isNotEmpty() }
        NotificationManagerCompat.from(this).notify(notificationTag, requestCode, notification)
    }

    companion object {
        const val CHANNEL_ID = "baseqr_asignaciones"
        const val EXTRA_NAV_TAB = "nav_tab"
        const val EXTRA_FOCUS_HOLD = "focus_hold_id"

        private const val PREFS_NAME = "baseqr_push_prefs"
        private const val KEY_FCM_TOKEN = "fcm_token"

        @Volatile
        var onTokenRefreshed: ((String) -> Unit)? = null

        fun ensureNotificationChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Asignaciones de Zona",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alertas de nuevas preasignaciones de Coordinación para Encargados de Zona."
                enableVibration(true)
                setShowBadge(true)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }
            manager.createNotificationChannel(channel)
        }

        fun saveFcmToken(context: Context, token: String) {
            if (token.isBlank()) return
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_FCM_TOKEN, token.trim())
                .apply()
        }

        fun getSavedFcmToken(context: Context): String {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_FCM_TOKEN, "")
                .orEmpty()
        }
    }
}
