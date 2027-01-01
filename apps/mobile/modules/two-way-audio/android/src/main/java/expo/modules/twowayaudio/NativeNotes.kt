package expo.modules.twowayaudio

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.util.Log
import com.facebook.react.ReactActivity
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * Notes about what JavaScript may never hear of, or hear of too late: a crash in Java or Kotlin,
 * and Android destroying the window. They are on the disk at once, and src/lib/diagnostics.ts
 * adds them to the app's log when it starts and when the app comes to the front.
 */
internal object NativeNotes {
    private const val TAG = "NativeNotes"
    private const val MAX_WINDOW_NOTES = 20

    /** The server refuses a longer text, together with every note sent beside it. */
    private const val MAX_STACK_CHARS = 2_000
    private const val MAX_CAUSES = 5
    private const val MAX_FRAMES = 10
    private const val MAX_TEXT_CHARS = 300

    /** A crash may not turn into an app that hangs. */
    private const val CRASH_WRITE_LIMIT_MS = 1_500L

    private var folder: File? = null
    private val crashed = AtomicBoolean(false)
    private var lastAt = 0L

    /** An error's message can repeat what somebody wrote, so JavaScript has to ask for it. */
    @Volatile
    var keepMessages = false

    fun install(application: Application) {
        folder = File(application.filesDir, "native-notes")
        noteCrashes()
        noteWindows(application)
    }

    /** One JSON text for each note. Reading them does not remove them. */
    @Synchronized
    fun read(): List<String> {
        val folder = folder ?: return emptyList()
        return listOf(File(folder, "windows.jsonl"), File(folder, "crash.json"))
            .filter { it.exists() }
            .flatMap { it.readLines() }
            .filter { it.isNotBlank() }
    }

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
        writer.isDaemon = true
        writer.start()
        writer.join(CRASH_WRITE_LIMIT_MS)
    }

    /** Only the last crash is kept. It takes the old one's place once it is complete. */
    private fun writeCrash(thread: String, error: Throwable) {
        val folder = folder ?: return
        val chain = generateSequence(error) { it.cause }.take(MAX_CAUSES).toList()
        val note = JSONObject()
            .put("at", System.currentTimeMillis())
            .put("kind", "crash")
            .put("thread", thread.take(MAX_TEXT_CHARS))
            .put("error", chain.joinToString(" < ") { it.javaClass.name }.take(MAX_TEXT_CHARS))
            .put("stack", stackOf(chain))
        if (keepMessages) {
            note.put("message", chain.mapNotNull { it.message }.joinToString(" < ").take(MAX_TEXT_CHARS))
        }

        folder.mkdirs()
        val unfinished = File(folder, "crash.tmp")
        unfinished.writeText(note.toString())
        unfinished.renameTo(File(folder, "crash.json"))
    }

    /** Built from the frames, because Java's own text begins with the message. */
    private fun stackOf(chain: List<Throwable>): String =
        chain.joinToString("\n") { error ->
            val frames = error.stackTrace.take(MAX_FRAMES).joinToString("") { "\n at $it" }
            error.javaClass.name + frames
        }.take(MAX_STACK_CHARS)

    /** Android calls these before React Native takes the screens down. */
    private fun noteWindows(application: Application) {
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                if (activity !is ReactActivity) return
                keepWindow(JSONObject().put("kind", "window created"))
            }

            override fun onActivityDestroyed(activity: Activity) {
                if (activity !is ReactActivity) return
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

    @Synchronized
    private fun keepWindow(note: JSONObject) {
        val folder = folder ?: return

        // JavaScript remembers the time of the last note it has read, so no two may share one.
        lastAt = maxOf(System.currentTimeMillis(), lastAt + 1)
        note.put("at", lastAt)
        try {
            folder.mkdirs()
            val file = File(folder, "windows.jsonl")
            val kept = if (file.exists()) file.readLines().takeLast(MAX_WINDOW_NOTES - 1) else emptyList()
            file.writeText((kept + note.toString()).joinToString("\n", postfix = "\n"))
        } catch (e: Exception) {
            Log.w(TAG, "Could not note what happened to the window", e)
        }
    }
}
