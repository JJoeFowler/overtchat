package expo.modules.twowayaudio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps a live voice call running while the screen is off or another app is in
 * front.
 *
 * Android silences the microphone of an app that is out of sight unless it runs
 * a foreground service of the microphone type, and that service can only be
 * started while the app is visible. A call therefore starts it as soon as the
 * microphone opens, and stops it when the call ends.
 *
 * The service does not touch the sound. It holds the notification, which
 * Android demands and which has the End button, and a lock that keeps the phone
 * awake. The companion object is what the rest of the module uses; there is at
 * most one call, so it speaks for the one service.
 *
 * Starting and stopping a service takes Android a moment, and a call can end
 * before its service has begun. Three things are therefore kept apart: `wanted`
 * is what the call asks for, `isRunning` is what Android has granted, and
 * `finished` says that we ended the service ourselves.
 */
class VoiceCallService : Service() {
    companion object {
        private const val TAG = "VoiceCallService"
        private const val CHANNEL_ID = "voice-call"
        /**
         * Any number but 0 will do. It only has to differ from the app's other
         * notifications.
         */
        private const val NOTIFICATION_ID = 0x0FE4
        private const val ACTION_END = "expo.modules.twowayaudio.END_CALL"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_END_LABEL = "endLabel"

        /**
         * What ended the call. src/lib/voice/audio.ts knows these words. This
         * one is the End button of the notification.
         */
        private const val END_BY_NOTIFICATION = "notification"
        /** The app was swiped away in the list of recent apps. */
        private const val END_BY_SWIPE = "swiped away"
        /**
         * Android ended the service, and nobody asked for that. The only one of
         * these three after which the person hears a signal.
         */
        const val END_BY_SYSTEM = "service stopped"

        private val mainHandler = Handler(Looper.getMainLooper())

        /**
         * Whether the current call wants the service. A start and a stop can
         * overtake each other, so every step looks here before it goes on.
         */
        @Volatile
        private var wanted = false
        val isWanted get() = wanted

        /**
         * The service that Android has created, or null. Only used on the main
         * thread.
         */
        private var instance: VoiceCallService? = null

        /** True once Android has accepted the service, so the call may outlive the visible screen. */
        @Volatile
        var isRunning = false
            private set

        /** Called on the main thread, with the cause, when a call ends from outside the chat screen. */
        @Volatile
        var onEndRequested: ((String) -> Unit)? = null

        /**
         * Asks Android for the service. Call only while the app is visible.
         *
         * Android starts it a moment later, in [onStartCommand]. A call that is
         * started while the service still runs for another one takes it over.
         *
         * @param title the text of the notification.
         * @param endLabel the text of its End button.
         * @return false when Android refuses to start it. True does not yet
         *   mean that it may use the microphone; [isRunning] says that.
         */
        fun start(context: Context, title: String, endLabel: String): Boolean {
            val intent = Intent(context, VoiceCallService::class.java)
                .putExtra(EXTRA_TITLE, title)
                .putExtra(EXTRA_END_LABEL, endLabel)

            wanted = true
            return try {
                ContextCompat.startForegroundService(context, intent)
                true
            } catch (e: RuntimeException) {
                // The call still works, but ends when the app leaves the screen.
                Log.w(TAG, "Could not start the voice call service", e)
                NativeNotes.keep("the call service could not start", "error" to e.javaClass.name)
                wanted = false
                false
            }
        }

        /**
         * Ends the service and its notification, because the call is over.
         *
         * [isRunning] is false at once, so that nobody relies on the service
         * from here on, and the listener is gone, so that this end is not
         * reported as one from outside. The service itself ends a moment later
         * on the main thread, unless a new call wants it by then. If Android
         * has not created it yet, there is nothing to end, and [onStartCommand]
         * sees that it is no longer wanted.
         */
        fun stop() {
            wanted = false
            isRunning = false
            onEndRequested = null

            mainHandler.post {
                if (!wanted) instance?.finish()
            }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    /** The newest start that Android has delivered; see [finish]. */
    private var lastStartId = 0
    private var finished = false

    /** Nobody connects to this service; it is only started and stopped. */
    override fun onBind(intent: Intent?): IBinder? = null

    /**
     * Remembers the service for [stop], which only has the companion object.
     */
    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    /**
     * Handles a start: either a call wants the service, or the person pressed
     * End in the notification.
     *
     * End reaches the call through [onEndRequested], which normally stops the
     * service too. If no call is left to answer, the service ends itself here.
     *
     * For a start, the notification comes before every check, then a stop that
     * has overtaken the start is respected, and only then does the call count
     * as running in the background. Android can still refuse the microphone at
     * this point, for example because the app has left the screen meanwhile.
     * The call then goes on without the service.
     *
     * @param intent carries the texts of the notification, or [ACTION_END].
     * @param startId Android's number for this start, for [finish].
     * @return always START_NOT_STICKY.
     */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId

        if (intent?.action == ACTION_END) {
            onEndRequested?.invoke(END_BY_NOTIFICATION)
            if (!wanted) finish()
            return START_NOT_STICKY
        }

        // Android stops the app if a service it started this way never reaches the foreground,
        // so do that first, even when the call has already ended.
        val notification = buildNotification(
            intent?.getStringExtra(EXTRA_TITLE).orEmpty(),
            intent?.getStringExtra(EXTRA_END_LABEL).orEmpty(),
        )
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundType())
        } catch (e: RuntimeException) {
            // The call still works, but ends when the app leaves the screen.
            Log.w(TAG, "Android refused the microphone service", e)
            NativeNotes.keep("Android refused the call service", "error" to e.javaClass.name)
            wanted = false
            finish()
            return START_NOT_STICKY
        }

        if (!wanted) {
            finish()
            return START_NOT_STICKY
        }

        holdWakeLock()
        finished = false
        isRunning = true

        // A call cannot be rebuilt after Android ends the process, so do not restart.
        return START_NOT_STICKY
    }

    /**
     * Swiping the app away ends the call, so the microphone never outlives the
     * app. The call is told first, since it needs the listener, and then the
     * service ends in any case.
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        onEndRequested?.invoke(END_BY_SWIPE)
        finish()
        super.onTaskRemoved(rootIntent)
    }

    /**
     * Cleans up when the service goes, and tells the call if that was not our
     * doing.
     *
     * `wanted` and not `finished` means that Android took the service away from
     * a running call. An older service that goes after a new one was created
     * leaves the new one's state alone.
     */
    override fun onDestroy() {
        releaseWakeLock()
        if (instance === this) {
            instance = null
            isRunning = false

            // Without its notification, a call would have no End button outside the app.
            if (wanted && !finished) onEndRequested?.invoke(END_BY_SYSTEM)
        }
        super.onDestroy()
    }

    /**
     * Ends this service: lets the phone sleep, takes the notification away, and
     * asks Android to stop it.
     *
     * `finished` is set first, so that [onDestroy] knows that this end was
     * wanted.
     */
    private fun finish() {
        finished = true
        isRunning = false
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        // With the start id, a newer call that is already starting keeps the service.
        stopSelf(lastStartId)
    }

    /**
     * The kind of service that Android is told about. The microphone type
     * exists from Android 11 on; older versions let any foreground service
     * record and are given 0, for "none".
     */
    private fun foregroundType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }

    /**
     * Keeps the processor awake with the screen off, until the service ends.
     *
     * While muted, and while the assistant is silent, nothing records or plays,
     * so nothing else keeps the connection awake. There is no time limit,
     * because a call has none. Does nothing if the lock is already held.
     */
    private fun holdWakeLock() {
        if (wakeLock != null) return

        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OvertChat:VoiceCall").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    /** Lets the phone sleep again. Does nothing if the lock is not held. */
    private fun releaseWakeLock() {
        wakeLock?.release()
        wakeLock = null
    }

    /**
     * Builds the notification of a call: silent, and with an End button that
     * works without opening the app. Touching the rest of it opens the app.
     *
     * It is shown at once, since Android may otherwise delay it by several
     * seconds. From Android 8 on, a notification needs a channel, which carries
     * the same text; creating it again only updates the name. From Android 13
     * on, people see the notification only if they allowed the app to show
     * them, but the service runs all the same.
     *
     * @param title the text of the notification, also the channel's name in
     *   Android's settings.
     * @param endLabel the text of the End button.
     */
    private fun buildNotification(title: String, endLabel: String): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, title, NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }

        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        val end = PendingIntent.getService(
            this,
            0,
            Intent(this, VoiceCallService::class.java).setAction(ACTION_END),
            PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(title)
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setOngoing(true)
            .setSilent(true)
            .addAction(0, endLabel, end)
            .build()
    }
}
