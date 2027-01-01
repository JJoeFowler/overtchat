package expo.modules.twowayaudio

import android.app.Activity
import android.app.Application
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.ReactActivity
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * Notes about what JavaScript may never hear of, or hear of too late: a crash in Java or Kotlin,
 * Android destroying the window, a call that is ended from outside the app, and Android limiting
 * the app because of battery or memory. Other parts of this module add failures of the sound and of
 * the call service with [keep]. The notes are on the disk at once, so they survive an app that
 * is killed. src/lib/diagnostics.ts adds them to the app's log when it starts, when the app comes
 * to the front, and every minute while JavaScript runs.
 */
internal object NativeNotes {
    private const val TAG = "NativeNotes"
    /**
     * How many notes are kept, not counting the crash, which has a file of its
     * own. The oldest goes first.
     */
    private const val MAX_WINDOW_NOTES = 60

    /**
     * The longest stack, in characters. The server refuses a text of more than
     * 2,500, together with every note sent beside it, so this leaves some room.
     */
    private const val MAX_STACK_CHARS = 2_000
    /**
     * How many errors of a chain ("caused by") are kept. The limit also ends a
     * chain that leads back to itself.
     */
    private const val MAX_CAUSES = 5
    /**
     * How many calls of each error's stack are kept, beginning where it was
     * thrown.
     */
    private const val MAX_FRAMES = 10
    /**
     * The longest message, thread name or list of error names, in characters.
     */
    private const val MAX_TEXT_CHARS = 300

    /**
     * How long a crash may be held up by writing about it. A crash may not turn
     * into an app that hangs.
     */
    private const val CRASH_WRITE_LIMIT_MS = 1_500L

    /**
     * Where the notes are, or null before [install]. In the app's own files,
     * not in its cache, which Android may empty.
     */
    private var folder: File? = null
    /**
     * True after the first crash. A second one often follows from the first and
     * must not take its place.
     */
    private val crashed = AtomicBoolean(false)
    /** The time of the last note that was not a crash, for [keepWindow]. */
    private var lastAt = 0L
    /**
     * The newest window. Held weakly, so that noting it does not keep a
     * destroyed one in memory.
     */
    private var window: WeakReference<Activity>? = null

    /** An error's message can repeat what somebody wrote, so JavaScript has to ask for it. */
    @Volatile
    var keepMessages = false

    /**
     * When Android last destroyed the window that was in use, in milliseconds
     * since 1970, or 0. A chat screen compares it with the time it appeared, to
     * know whether it went away because of that or because somebody left the
     * chat.
     */
    @Volatile
    var windowDestroyedAt = 0L
        private set

    /**
     * Begins to note crashes, windows, and the limits Android puts on the app.
     * Call it once, when the process starts and before the first window; a
     * second call would note everything twice.
     *
     * @param application gives the folder, and tells about its windows and its
     *   limits.
     */
    fun install(application: Application) {
        folder = File(application.filesDir, "native-notes")
        noteCrashes()
        noteWindows(application)
        noteLimits(application)
    }

    /**
     * Keeps one note about something outside JavaScript, such as a refused call service.
     *
     * It is on the disk when this returns. A failure to write it is not thrown, so this can be
     * called in the middle of anything. Before [install], nothing is kept.
     *
     * @param kind what happened, as a fixed sentence. The log shows it as it is.
     * @param details facts by name. They must not hold what somebody wrote or said.
     */
    fun keep(kind: String, vararg details: Pair<String, Any>) {
        val note = JSONObject().put("kind", kind)
        for ((name, value) in details) note.put(name, value)
        keepWindow(note)
    }

    /**
     * All notes that are kept, with the last crash at the end.
     *
     * Reading them does not remove them, because the app may end before
     * JavaScript has saved what it read. JavaScript remembers how far it got
     * instead.
     *
     * @return one JSON text for each note, with at least `at` (milliseconds
     *   since 1970) and `kind`. A text can be incomplete if the app ended while
     *   it was being written.
     * @throws java.io.IOException if a file is there but cannot be read.
     */
    @Synchronized
    fun read(): List<String> {
        val folder = folder ?: return emptyList()
        return listOf(File(folder, "windows.jsonl"), File(folder, "crash.json"))
            .filter { it.exists() }
            .flatMap { it.readLines() }
            .filter { it.isNotBlank() }
    }

    /**
     * Puts our own handler for uncaught errors before the one that is there,
     * which belongs to React Native or Android.
     *
     * Ours writes the note and always hands the error on, even when the note
     * fails, so that the app ends exactly as it would have without us.
     */
    private fun noteCrashes() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                keepCrash(thread.name, error)
            } catch (_: Throwable) {
                // The crash itself has to go on, whatever happens here.
            } finally {
                previous?.uncaughtException(thread, error)
            }
        }
    }

    /**
     * Writes down the crash that ends the app, in place of the one from an
     * earlier run, and waits for that at most [CRASH_WRITE_LIMIT_MS]. Later
     * errors of the same process are ignored.
     *
     * @param thread the name of the thread that crashed.
     * @param error what nobody caught.
     */
    private fun keepCrash(thread: String, error: Throwable) {
        if (!crashed.compareAndSet(false, true)) return

        // On its own thread, because neither the disk nor the error's own code may hold up the end.
        val writer = Thread {
            try {
                writeCrash(thread, error)
            } catch (_: Throwable) {
                // There is nowhere left to write this.
            }
        }
        // A thread of this kind does not keep the process alive if it hangs.
        writer.isDaemon = true
        writer.start()
        writer.join(CRASH_WRITE_LIMIT_MS)
    }

    /**
     * Writes a crash as one JSON text: when, in which thread, the names of the
     * errors, the stack, whether a call was running, and the messages only if
     * [keepMessages] allows it.
     *
     * Only the last crash is kept. The new note is written to a second file and
     * takes the old one's place once it is complete, so a process that ends in
     * the middle leaves the old note whole.
     *
     * @param thread the name of the thread that crashed.
     * @param error the error, whose causes are followed up to [MAX_CAUSES].
     */
    private fun writeCrash(thread: String, error: Throwable) {
        val folder = folder ?: return
        val chain = generateSequence(error) { it.cause }.take(MAX_CAUSES).toList()
        val note = JSONObject()
            .put("at", System.currentTimeMillis())
            .put("kind", "crash")
            .put("thread", thread.take(MAX_TEXT_CHARS))
            .put("error", chain.joinToString(" < ") { it.javaClass.name }.take(MAX_TEXT_CHARS))
            .put("stack", stackOf(chain))
            .put("callRunning", VoiceCallService.isRunning)
        if (keepMessages) {
            note.put("message", chain.mapNotNull { it.message }.joinToString(" < ").take(MAX_TEXT_CHARS))
        }

        folder.mkdirs()
        val unfinished = File(folder, "crash.tmp")
        unfinished.writeText(note.toString())
        unfinished.renameTo(File(folder, "crash.json"))
    }

    /**
     * The errors with their first frames, one below the other, cut to
     * [MAX_STACK_CHARS].
     *
     * Built from the frames, because Java's own text begins with the message,
     * which can repeat what somebody wrote.
     *
     * @param chain the error, then what caused it.
     */
    private fun stackOf(chain: List<Throwable>): String =
        chain.joinToString("\n") { error ->
            val frames = error.stackTrace.take(MAX_FRAMES).joinToString("") { "\n at $it" }
            error.javaClass.name + frames
        }.take(MAX_STACK_CHARS)

    /**
     * Notes when Android creates or destroys the app's window.
     *
     * Android can destroy the window while the process and a call go on, and
     * JavaScript is not told why its screens go away. Android calls these
     * before React Native takes the screens down, so [windowDestroyedAt] is
     * already set when a chat screen asks for it. Windows of other kinds, such
     * as the one that asks for a permission, are left out.
     *
     * The note says whether the window was `finishing` (closed on purpose) or
     * `changingConfiguration` (about to be created again). If neither, Android
     * took it away.
     */
    private fun noteWindows(application: Application) {
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                if (activity !is ReactActivity) return
                window = WeakReference(activity)
                keepWindow(JSONObject().put("kind", "window created"))
            }

            override fun onActivityDestroyed(activity: Activity) {
                if (activity !is ReactActivity) return
                // An old window can go after a new one has taken its place.
                if (window?.get() === activity) windowDestroyedAt = System.currentTimeMillis()
                keepWindow(
                    JSONObject()
                        .put("kind", "window destroyed")
                        .put("finishing", activity.isFinishing)
                        .put("changingConfiguration", activity.isChangingConfigurations)
                )
            }

            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        })
    }

    /**
     * Notes the limits that Android puts on the app or the phone: memory that
     * runs out, and the change to or from battery saving and deep sleep.
     *
     * Deep sleep can cut the network of a call behind a dark screen, and up to
     * Android 13 the phone warns a running app when memory gets short. Without
     * these notes such a call would seem to have ended for no reason. From
     * Android 14 on, an app that runs a call no longer gets those warnings, so
     * their absence says nothing there; the memory in the notes of the call,
     * which [ExpoTwoWayAudioModule] adds, has to show it. The levels of warning
     * are kept only during a call, but a phone that is out of memory is noted
     * whenever Android says so. If Android refuses the listener for the battery,
     * that is noted and the app starts all the same.
     *
     * @param application gets the listeners, which stay until the process ends.
     */
    private fun noteLimits(application: Application) {
        application.registerComponentCallbacks(object : ComponentCallbacks2 {
            override fun onTrimMemory(level: Int) {
                // Android also calls this each time the app goes out of sight. That says nothing.
                if (VoiceCallService.isRunning && level != ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
                    keep("Android wants memory back", "level" to level)
                }
            }

            @Suppress("OVERRIDE_DEPRECATION")
            override fun onLowMemory() = keep("the phone is out of memory")

            override fun onConfigurationChanged(newConfig: Configuration) {}
        })

        val power = application.getSystemService(Context.POWER_SERVICE) as PowerManager
        val changes = IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        changes.addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = keep(
                "the phone's battery mode changed",
                "batterySaver" to power.isPowerSaveMode,
                "deepSleep" to power.isDeviceIdleMode,
            )
        }
        try {
            ContextCompat.registerReceiver(application, receiver, changes, ContextCompat.RECEIVER_NOT_EXPORTED)
        } catch (e: RuntimeException) {
            // The app has to start all the same.
            keep("could not follow the battery mode", "error" to e.javaClass.name)
        }
    }

    /**
     * Adds a time and whether a call is running to a note, and writes it to the
     * disk at once, because the process may end next.
     *
     * The file holds one JSON text on each line, and is written again as a
     * whole with the newest [MAX_WINDOW_NOTES]. A failure is only written to
     * Android's log: a note is never worth a crash.
     *
     * Synchronized with [read], so that nobody reads half a file.
     *
     * @param note what happened, with its `kind`.
     */
    @Synchronized
    private fun keepWindow(note: JSONObject) {
        val folder = folder ?: return

        // JavaScript remembers the time of the last note it has read, so no two may share one.
        lastAt = maxOf(System.currentTimeMillis(), lastAt + 1)
        note.put("at", lastAt).put("callRunning", VoiceCallService.isRunning)
        try {
            folder.mkdirs()
            val file = File(folder, "windows.jsonl")
            val kept = if (file.exists()) file.readLines().takeLast(MAX_WINDOW_NOTES - 1) else emptyList()
            file.writeText((kept + note.toString()).joinToString("\n", postfix = "\n"))
        } catch (e: Exception) {
            Log.w(TAG, "Could not keep a note", e)
        }
    }
}
