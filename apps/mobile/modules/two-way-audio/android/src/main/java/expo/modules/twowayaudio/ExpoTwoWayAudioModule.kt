package expo.modules.twowayaudio

import AudioEngine
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.os.bundleOf
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.interfaces.permissions.Permissions

/**
 * What JavaScript can call of Android's side of a voice call, and the events it
 * gets back.
 *
 * The sound itself is the work of [AudioEngine]; this class owns the one engine
 * there is, and decides when it opens and closes. With it come the things that
 * only make sense beside a call: the service that keeps a call alive with the
 * screen off ([VoiceCallService]), the lock that keeps the phone awake while a
 * message is read aloud, the state of the phone for the notes about a call, and
 * what is known about earlier crashes and exits ([NativeNotes]).
 *
 * JavaScript asks for the Android-only functions with `?.`, because iOS and
 * older versions of the app don't have them.
 */
class ExpoTwoWayAudioModule : Module() {
    companion object {
        private const val ON_MIC_DATA_EVENT = "onMicrophoneData"
        private const val ON_INPUT_VOLUME_LEVEL_EVENT = "onInputVolumeLevelData"
        private const val ON_OUTPUT_VOLUME_LEVEL_EVENT = "onOutputVolumeLevelData"
        private const val ON_RECORDING_CHANGE_EVENT = "onRecordingChange"
        private const val ON_AUDIO_INTERRUPTION_EVENT = "onAudioInterruption"
        /**
         * A call ends for a reason outside the chat screen; the data is one of
         * the causes in [VoiceCallService].
         */
        private const val ON_CALL_END_REQUESTED_EVENT = "onCallEndRequested"

        /**
         * The name of the task that keeps JavaScript's timers going during a
         * call. It has to be the name that src/lib/voice/audio.ts registers.
         */
        private const val CALL_TASK = "OvertChatVoiceCall"

        /**
         * The longest that reading aloud keeps the phone awake after its last
         * piece of sound began. Longer than any piece takes to read. If
         * JavaScript ends without saying so, the phone sleeps again after this
         * time.
         */
        private const val READING_LIMIT_MS = 10 * 60_000L

        /**
         * How long the sound stays open after Android ended a call. Longer than
         * the signal that tells the person that the call is over.
         */
        private const val LAST_SIGNAL_MS = 3_000L

        @Volatile
        var audioEngine: AudioEngine? = null
    }

    /**
     * The number of the running [CALL_TASK], or null. Only read and written on
     * the main thread, because React Native starts and finishes tasks there.
     */
    private var callTaskId: Int? = null

    /** Held while a message is read aloud, for the moments between two pieces of sound. */
    private var readingLock: PowerManager.WakeLock? = null

    override fun definition() = ModuleDefinition {
        Name("ExpoTwoWayAudio")
        // With the call service running, the call goes on without the visible
        // screen. Without it, Android would silence the microphone, so the
        // sound is closed and JavaScript hears "background", which ends the
        // call or the recording.
        OnActivityEntersBackground {
            if (VoiceCallService.isRunning) return@OnActivityEntersBackground
            audioEngine?.tearDown()
            audioEngine = null
            sendEvent(
                ON_AUDIO_INTERRUPTION_EVENT,
                mapOf("data" to "background", "cause" to "the app left the screen without the call service"),
            )
        }
        // The app's JavaScript is going away for good. Nobody could end a call
        // or a reading after that, so everything they hold is given back here.
        OnDestroy {
            // Any call ends with it, and JavaScript is no longer there to say so.
            NativeNotes.keep("JavaScript was taken down", "engineOpen" to (audioEngine != null))
            keepAwakeForReading(false)
            stopCallService()
            audioEngine?.tearDown()
            audioEngine = null
        }
        // Uses the engine that is there already, or opens a new one. A failure
        // is answered with false and not thrown.
        AsyncFunction("initialize") { promise: Promise ->
            try {
                if (audioEngine != null) {
                    promise.resolve(true)
                    return@AsyncFunction
                }
                audioEngine = appContext.reactContext?.let { AudioEngine(it) }
                setupCallbacks()
                promise.resolve(true)
            } catch (e: Exception) {
                Log.e("AudioEngine", "Could not initialize audio", e)
                NativeNotes.keep("the sound could not be set up", "error" to e.javaClass.name)
                promise.resolve(false)
            }
        }

         Function("releaseAudioSession") {
             audioEngine?.releaseAudioSession()
             null
         }

         Function("isRecording") {
             audioEngine?.isRecording ?: false
         }

         Function("startDictation") {
             val isRecording = audioEngine?.startDictation() ?: false
             sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf("data" to isRecording))
             isRecording
         }

         Function("toggleRecording") { value: Boolean ->
             audioEngine?.let { engine ->
                 val isRecording = engine.toggleRecording(value)
                 sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf("data" to isRecording))
                 isRecording
             } ?: false
         }

         // Returns whether Android let us ask for the service. Whether it
         // really runs is known a moment later, from isCallServiceRunning.
         Function("startCallService") { title: String, endLabel: String ->
             startCallService(title, endLabel)
         }

         Function("keepAwakeForReading") { on: Boolean ->
             keepAwakeForReading(on)
         }

         Function("isCallServiceRunning") {
             VoiceCallService.isRunning
         }

         Function("phoneState") {
             phoneState()
         }

         // earlierExits, nativeNotes and keepCrashMessages are for the app's
         // log (src/lib/diagnostics.ts). windowDestroyedAt tells a chat screen
         // whether it went away because its window did.
         Function("earlierExits") {
             earlierExits()
         }

         Function("nativeNotes") {
             NativeNotes.read()
         }

         // Off unless the server's setting asks for full errors, because an
         // error's message can repeat what somebody wrote.
         Function("keepCrashMessages") { keep: Boolean ->
             NativeNotes.keepMessages = keep
         }

         // JavaScript's numbers are Doubles.
         Function("windowDestroyedAt") {
             NativeNotes.windowDestroyedAt.toDouble()
         }

         // The end of every call that JavaScript ends itself. The service goes
         // first, so that its notification is gone as soon as the call is.
         Function("tearDown") {
             stopCallService()
             audioEngine?.tearDown()
             audioEngine = null
             null
         }

         Function("restart") {
             audioEngine?.resumeRecordingAndPlayer()
             sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf(
                 "data" to (audioEngine?.isRecording ?: false)
             ))
         }

         Function("playPCMData") { data: kotlin.ByteArray ->
             audioEngine?.playPCMData(data)
         }

         Function("bypassVoiceProcessing") { bypass: Boolean ->
             audioEngine?.bypassVoiceProcessing(bypass)
         }

         Function("isPlaying") {
             audioEngine?.isPlaying ?: false
         }

         Function("stopPlayback") {
             audioEngine?.stopPlayback()
         }

         Function("pausePlayback") {
             audioEngine?.pausePlayback()
         }

         Function("resumePlayback") {
             audioEngine?.resumePlayback()
         }

        Function("getMicrophoneModeIOS") {
            throw UnsupportedOperationException("getMicrophoneModeIOS is only supported on iOS")
        }

        Function ("setMicrophoneModeIOS") {
            throw UnsupportedOperationException("setMicrophoneModeIOS is only supported on iOS")
        }

         AsyncFunction("getMicrophonePermissionsAsync") { promise: Promise ->
             Permissions.getPermissionsWithPermissionsManager(
                 appContext.permissions,
                 promise,
                 android.Manifest.permission.RECORD_AUDIO
             )
         }

         AsyncFunction("requestMicrophonePermissionsAsync") { promise: Promise ->
             Permissions.askForPermissionsWithPermissionsManager(
                 appContext.permissions,
                 promise,
                 android.Manifest.permission.RECORD_AUDIO
             )
         }

        // Register events
        Events(
            ON_MIC_DATA_EVENT,
            ON_INPUT_VOLUME_LEVEL_EVENT,
            ON_OUTPUT_VOLUME_LEVEL_EVENT,
            ON_RECORDING_CHANGE_EVENT,
            ON_AUDIO_INTERRUPTION_EVENT,
            ON_CALL_END_REQUESTED_EVENT
        )
    }

    /**
     * What the phone does right now that can end or silence a call: its screen,
     * battery and memory, whether Android lets the app work in the background,
     * and who has the microphone and the sound.
     *
     * src/lib/voice adds it to the notes about a call. The names are plain words,
     * because people read them there. Before React Native is ready the map is
     * empty. `heat` is null before Android 10, and `backgroundRestricted` is
     * false before Android 9, because older versions can't tell.
     *
     * The memory is there because an app that fills its own can lose its window
     * or be ended, although the phone has plenty left. `javaHeapMb` is what the
     * app uses of the memory for Java objects, including what could be cleaned
     * up, and `javaHeapLimitMb` the most that Android allows. `nativeHeapMb` is
     * what its C++ code has asked for, where React Native keeps much of what it
     * draws. It doesn't include the memory of the JavaScript engine.
     * `phoneFreeMemoryMb` is about the whole phone.
     *
     * @return the states by name, each a boolean except `heat` and the four
     *   that end in `Mb`, which are numbers.
     */
    private fun phoneState(): Map<String, Any?> {
        val context = appContext.reactContext ?: return emptyMap()
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val activities = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val memory = ActivityManager.MemoryInfo().also { activities.getMemoryInfo(it) }

        val java = Runtime.getRuntime()

        return mapOf(
            "screenOn" to power.isInteractive,
            "locked" to isLocked(context),
            "batterySaver" to power.isPowerSaveMode,
            "deepSleep" to power.isDeviceIdleMode,
            "batteryUnrestricted" to power.isIgnoringBatteryOptimizations(context.packageName),
            "backgroundRestricted" to
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && activities.isBackgroundRestricted),
            // From 0, cool, to 6, about to switch off.
            "heat" to if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) power.currentThermalStatus else null,
            "lowMemory" to memory.lowMemory,
            "phoneFreeMemoryMb" to inMb(memory.availMem),
            "javaHeapMb" to inMb(java.totalMemory() - java.freeMemory()),
            "javaHeapLimitMb" to inMb(java.maxMemory()),
            "nativeHeapMb" to inMb(Debug.getNativeHeapAllocatedSize()),
            "callService" to VoiceCallService.isRunning,
            "recording" to (audioEngine?.isRecording ?: false),
            "microphoneSilenced" to (audioEngine?.captureSilenced ?: false),
            "soundTaken" to (audioEngine?.playbackPaused ?: false),
        )
    }

    /** Bytes as whole megabytes, rounded down. */
    private fun inMb(bytes: Long): Int = (bytes / (1024 * 1024)).toInt()

    /** Whether the lock screen is showing, also when it needs no code. */
    private fun isLocked(context: Context): Boolean =
        (context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked

    /**
     * Why Android ended this app the last ten times, newest first.
     *
     * JavaScript cannot see its own end, so the log asks for it at the next
     * start. Android keeps the list only from version 11 on; before that, and
     * before React Native is ready, the list is empty. Reading it does not
     * remove anything, so JavaScript remembers which entries it already has.
     *
     * @return for each exit: `at` (milliseconds since 1970), `reason` in words,
     *   `status` (the exit code or the number of the signal), `importance`
     *   (Android's number for how visible the app was; higher is less visible),
     *   `description` (Android's own remark, or null), and `memoryMb` (the
     *   memory used at the end).
     */
    private fun earlierExits(): List<Map<String, Any?>> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
        val context = appContext.reactContext ?: return emptyList()
        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager

        return manager.getHistoricalProcessExitReasons(context.packageName, 0, 10).map { exit ->
            mapOf(
                "at" to exit.timestamp.toDouble(),
                "reason" to exitReason(exit.reason),
                "status" to exit.status,
                "importance" to exit.importance,
                "description" to exit.description,
                "memoryMb" to (exit.pss / 1024).toInt()
            )
        }
    }

    /**
     * Android's number for an exit in words, for a log that people read.
     *
     * @param reason one of the `REASON_` values of ApplicationExitInfo. One
     *   that a newer Android has added comes out as "unknown" with its number.
     */
    private fun exitReason(reason: Int): String = when (reason) {
        ApplicationExitInfo.REASON_EXIT_SELF -> "closed itself"
        ApplicationExitInfo.REASON_SIGNALED -> "killed by a signal"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "low memory"
        ApplicationExitInfo.REASON_CRASH -> "crash"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "native crash"
        ApplicationExitInfo.REASON_ANR -> "not responding"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "failed to start"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "permission changed"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "used too much"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "closed by the person"
        ApplicationExitInfo.REASON_USER_STOPPED -> "user stopped"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "something it needs ended"
        ApplicationExitInfo.REASON_OTHER -> "other"
        else -> "unknown ($reason)"
    }

    /**
     * Lets the current call go on with the screen off, by starting
     * [VoiceCallService], and prepares for an end that comes from outside the
     * chat.
     *
     * JavaScript calls this right after the microphone has opened, while the
     * app is still visible; later Android would refuse. The listener is set
     * before the service starts, since the service may call it at any time from
     * then on.
     *
     * When the call is ended from outside, that is noted first, with the cause
     * and whether the phone was locked and its screen on. Then everything is
     * released here, and only then does JavaScript hear why. If Android itself stopped the
     * service, the sound stays open a little longer, without the microphone,
     * because the person did not ask for the end and should hear a signal.
     * JavaScript plays it and closes the engine. If it doesn't, the engine
     * closes after [LAST_SIGNAL_MS], unless a newer call has a new one by then.
     *
     * A task for JavaScript starts with the service. It does nothing itself,
     * but while it runs, React Native keeps timers going. The call needs them
     * to notice a lost connection and to try again.
     *
     * @param title the text of the notification, in the person's language.
     * @param endLabel the text of its End button.
     * @return false if there is no React Native yet or Android refused the
     *   service. The call then still works, but ends when the app leaves the
     *   screen.
     */
    private fun startCallService(title: String, endLabel: String): Boolean {
        val context = appContext.reactContext as? ReactContext ?: return false

        VoiceCallService.onEndRequested = { cause ->
            // The End button also works on a locked phone, so a pocket can press it. A dark screen
            // or a cause other than "notification" rules that out.
            val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            NativeNotes.keep(
                "the call was ended from outside the app",
                "cause" to cause,
                "locked" to isLocked(context),
                "screenOn" to power.isInteractive,
            )
            // Release the microphone here: JavaScript may already be shutting down.
            stopCallService()
            val engine = audioEngine
            if (cause == VoiceCallService.END_BY_SYSTEM && engine != null) {
                // Nobody asked for this end, so JavaScript plays a signal before it closes the sound.
                engine.toggleRecording(false)
                Handler(Looper.getMainLooper()).postDelayed({
                    if (audioEngine === engine) {
                        engine.tearDown()
                        audioEngine = null
                    }
                }, LAST_SIGNAL_MS)
            } else {
                engine?.tearDown()
                audioEngine = null
            }
            sendEvent(ON_CALL_END_REQUESTED_EVENT, mapOf("data" to cause))
        }

        if (!VoiceCallService.start(context, title, endLabel)) {
            VoiceCallService.onEndRequested = null
            return false
        }

        // React Native stops JavaScript timers when the screen goes off, unless a task is running.
        UiThreadUtil.runOnUiThread {
            // The call can end before this runs.
            if (callTaskId == null && VoiceCallService.isWanted && context.hasActiveReactInstance()) {
                callTaskId = HeadlessJsTaskContext.getInstance(context)
                    .startTask(HeadlessJsTaskConfig(CALL_TASK, Arguments.createMap(), 0, true))
            }
        }
        return true
    }

    /**
     * Ends the call service, its notification, and the task that keeps timers
     * going. Safe to call when none of them runs. The task is finished on the
     * main thread, a moment later than this returns.
     */
    private fun stopCallService() {
        VoiceCallService.stop()

        val context = appContext.reactContext as? ReactContext
        UiThreadUtil.runOnUiThread {
            callTaskId?.let { id ->
                callTaskId = null
                context?.let { HeadlessJsTaskContext.getInstance(it).finishTask(id) }
            }
        }
    }

    private fun setupCallbacks() {
        audioEngine?.apply {
            onMicDataCallback = { data ->
                sendEvent(ON_MIC_DATA_EVENT, bundleOf("data" to data))
            }
            onInputVolumeCallback = { level ->
                sendEvent(ON_INPUT_VOLUME_LEVEL_EVENT, bundleOf("data" to level))
            }
            onOutputVolumeCallback = { level ->
                sendEvent(ON_OUTPUT_VOLUME_LEVEL_EVENT, bundleOf("data" to level))
            }
            onAudioInterruptionCallback = { data, cause ->
                sendEvent(ON_AUDIO_INTERRUPTION_EVENT, bundleOf("data" to data, "cause" to cause))
                sendEvent(ON_RECORDING_CHANGE_EVENT, bundleOf(
                    "data" to (audioEngine?.isRecording ?: false)
                ))
            }
        }
    }

    /**
     * Keeps the phone awake while a message is read aloud, or lets it sleep
     * again.
     *
     * A player keeps the phone awake only while it plays. In the moment between
     * two pieces, a phone with its screen off falls asleep, and the next piece
     * never starts. Call it again for each piece: the time limit then starts
     * anew. The lock doesn't count how often it was taken, so one call with
     * false ends it.
     *
     * @param on false when the reading is over, for whatever reason.
     */
    private fun keepAwakeForReading(on: Boolean) {
        if (!on) {
            readingLock?.let { if (it.isHeld) it.release() }
            readingLock = null
            return
        }
        val lock = readingLock ?: run {
            val power = appContext.reactContext?.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OvertChat:Reading").apply {
                setReferenceCounted(false)
            }
        }
        lock.acquire(READING_LIMIT_MS)
        readingLock = lock
    }
}
