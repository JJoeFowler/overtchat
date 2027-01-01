package expo.modules.twowayaudio

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Starts [NativeNotes] together with the app.
 *
 * A crash or a destroyed window can come before anything asks for the audio
 * module, so waiting for JavaScript to load it would be too late. Expo finds
 * this class by its name, and calls it before the first screen and before
 * JavaScript.
 */
class TwoWayAudioPackage : Package {
    /**
     * Asks Expo to be told when the app's process begins. That is the only
     * event used here, and all it does is [NativeNotes.install].
     *
     * @param context not needed, because the listener gets the application
     *   itself.
     * @return the one listener.
     */
    override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
        listOf(object : ApplicationLifecycleListener {
            override fun onCreate(application: Application) = NativeNotes.install(application)
        })
}
