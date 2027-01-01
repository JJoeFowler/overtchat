import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.RequiresApi
import expo.modules.twowayaudio.NativeNotes
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.Queue
import java.util.concurrent.Executors
import kotlin.math.pow


/**
 * Owns everything a voice call or a dictation uses of Android's sound: one
 * recorder, one player, the audio focus, and the communication route (speaker,
 * wired or Bluetooth headset).
 *
 * Sound is 24 kHz, mono, 16-bit PCM in both directions. Recorded sound leaves
 * through [onMicDataCallback]; sound to play comes in through [playPCMData] and
 * waits in a queue that one playback thread empties.
 *
 * There are two kinds of use. A CONVERSATION records and plays, holds the
 * focus, and waits through a short interruption such as a phone call. A
 * DICTATION only records, so losing the focus does not stop it.
 *
 * Threads: JavaScript's threads and the main thread call the public functions,
 * Android calls the listeners on the main thread, and the microphone and the
 * player have one thread each. Playing and recording therefore happen with
 * [lock] held, and most functions do nothing once [closed] is set. The blocking
 * read of the microphone runs outside the lock. An engine cannot be used again
 * after [tearDown]; the module then creates a new one.
 */
class AudioEngine (context: Context) {
    private val SAMPLE_RATE = 24000
    private val AUDIO_FORMAT = AudioFormat.ENCODING_PCM_16BIT
    private val CHANNEL_CONFIG = AudioFormat.CHANNEL_IN_MONO

    private lateinit var audioRecord: AudioRecord
    private lateinit var audioManager: AudioManager
    private lateinit var audioTrack: AudioTrack
    private var audioFocusRequest: AudioFocusRequest? = null
    private val audioSampleQueue: Queue<ByteArray> = ConcurrentLinkedQueue()
    private var echoCanceler: AcousticEchoCanceler? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private val executorServiceMicrophone = Executors.newFixedThreadPool(1)
    private val executorServicePlayback = Executors.newFixedThreadPool(1)
    private enum class CaptureMode { CONVERSATION, DICTATION }
    private var captureMode = CaptureMode.CONVERSATION
    private val mainHandler = Handler(Looper.getMainLooper())

    /** Android gives this app nothing but silence, for example because another app records. */
    @Volatile var captureSilenced = false
        private set
    /**
     * Hears from Android when another app, such as a phone call, takes the
     * microphone away or gives it back.
     *
     * Android doesn't fail the recording then. It goes on and delivers zeros,
     * which would look like a person who is silent. Android reports the
     * recordings of all apps, so the one with our session id is picked out; a
     * report without it says nothing about us and is ignored. It comes on the
     * main thread, where the engine may just have been closed, hence the lock
     * and the checks.
     */
    private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
            synchronized(lock) {
                if (closed || !isRecording || !::audioRecord.isInitialized) return
                val config = configs.firstOrNull { it.clientAudioSessionId == audioRecord.audioSessionId }
                    ?: return
                setCaptureSilenced(config.isClientSilenced)
            }
        }
    }
    /**
     * Moves the sound when a headset is connected or disconnected. Android
     * calls it on the main thread, and also once at registration, with the
     * devices that are already there.
     */
    private val deviceCallback = object : android.media.AudioDeviceCallback() {
        override fun onAudioDevicesAdded(devices: Array<out AudioDeviceInfo>) = devicesChanged()
        override fun onAudioDevicesRemoved(devices: Array<out AudioDeviceInfo>) = devicesChanged()

        /**
         * Chooses the route again, but only while we hold it. Without a call or
         * a recording, the route belongs to whatever else is playing.
         */
        private fun devicesChanged() {
            synchronized(lock) {
                if (!closed && communicationRouteActive) updateAudioRouting()
            }
        }
    }
    private var communicationRouteActive = false

    /** Another app has the sound for a moment. A conversation waits and then goes on. */
    @Volatile var playbackPaused = false
        private set
    /**
     * What JavaScript was last told by [reportPaused], so that it hears each
     * change once.
     */
    private var reportedPaused = false
    private var bridgeWindowStartedAtMs = System.currentTimeMillis()
    private var micEvents = 0
    private var micBytes = 0L
    private var playbackEvents = 0
    private var playbackQueuedBytes = 0L
    private var playbackWrites = 0
    private var playbackWriteBytes = 0L

    @Volatile var isRecording = false
    private var isRecordingBeforePause = false
    @Volatile var isPlaying = false

    /**
     * Held for every use of the player and the recorder. JavaScript's thread
     * closes the engine while Android calls in on the main thread, and a
     * released player throws when it is used.
     *
     * Callbacks to JavaScript about pauses and ends mostly run while it is held
     * too, those with the microphone's sound and level don't. Kotlin's
     * `synchronized` lets the thread that has the lock take it again, so
     * functions that lock may call each other.
     */
    private val lock = Any()
    private var playbackGeneration = 0
    private var closed = false

    // Callbacks
    var onMicDataCallback: ((ByteArray) -> Unit)? = null
    var onInputVolumeCallback: ((Float) -> Unit)? = null
    var onOutputVolumeCallback: ((Float) -> Unit)? = null

    /**
     * Told what happened, and then why. JavaScript acts on the first, a fixed word such as
     * "blocked". The second is a sentence for the log: several causes end a call in the same way.
     */
    var onAudioInterruptionCallback: ((String, String) -> Unit)? = null

    init {
        initializeAudio(context)
    }

    private fun flushBridgeStats(reason: String) {
        val now = System.currentTimeMillis()
        val elapsedMs = now - bridgeWindowStartedAtMs
        if (elapsedMs < 1000) {
            return
        }
        Log.d(
            "AudioEngine",
            "[bridge] $reason mic=$micEvents" +
                "ev/${micBytes}B playbackQueue=$playbackEvents" +
                "ev/${playbackQueuedBytes}B playbackWrites=$playbackWrites" +
                "ev/${playbackWriteBytes}B windowMs=$elapsedMs"
        )
        bridgeWindowStartedAtMs = now
        micEvents = 0
        micBytes = 0
        playbackEvents = 0
        playbackQueuedBytes = 0
        playbackWrites = 0
        playbackWriteBytes = 0
    }

    @SuppressLint("NewApi")
    private fun initializeAudio(context:Context) {
        audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        // Initialization must not interrupt music before a capture/playback operation owns a session.
        audioManager.registerAudioDeviceCallback(deviceCallback, mainHandler)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            audioManager.registerAudioRecordingCallback(recordingCallback, mainHandler)
        }

        val bufferSize = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AUDIO_FORMAT
        )

        audioTrack = AudioTrack(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
            AudioFormat.Builder()
                .setEncoding(AUDIO_FORMAT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build(),
            bufferSize,
            AudioTrack.MODE_STREAM,
            audioManager.generateAudioSessionId()
        )
    }

    /**
     * Picks where a call is heard and which microphone it uses.
     *
     * The first device that is available wins, in this order: a Bluetooth
     * headset or hearing aid, a wired or USB device, the loudspeaker. Android
     * derives the matching microphone from the chosen output. A headset comes
     * first because somebody who wears one expects the call in it. USB devices
     * that don't call themselves a headset, and hearing aids, count as
     * headphones; otherwise the call would come out of the loudspeaker for
     * everybody to hear.
     *
     * From Android 12 on, one communication device is set. If there is none, or
     * Android refuses it, the choice is cleared and Android decides. Before
     * Android 12, the Bluetooth call channel and the loudspeaker are switched
     * one by one: the channel is opened if there is a Bluetooth headset, and the
     * loudspeaker is used only if there is neither that nor any of the other
     * devices.
     *
     * From Android 12 on, the result is written to Android's own log with the
     * numeric types of all devices, to see afterwards why a call came out of
     * the wrong one.
     *
     * The caller holds [lock] and has set the communication mode; see
     * [activateCommunicationRoute].
     */
    @SuppressLint("NewApi")
    private fun updateAudioRouting() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val devices = audioManager.availableCommunicationDevices
            // A2DP is a music output, not a microphone route. Android chooses the matching
            // input for a valid communication sink (including SCO and BLE headsets).
            val selected = devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                it.type == AudioDeviceInfo.TYPE_HEARING_AID }
                ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    it.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
                    // Some USB-C headphones and adapters do not say that they are a headset.
                    it.type == AudioDeviceInfo.TYPE_USB_DEVICE }
                ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            val routed = try {
                selected != null && audioManager.setCommunicationDevice(selected)
            } catch (_: IllegalArgumentException) {
                // The device disconnected between enumeration and selection.
                false
            }
            if (!routed) audioManager.clearCommunicationDevice()
            Log.i(
                "AudioEngine",
                "Audio route: available=${devices.map { it.type }} chosen=${selected?.type} accepted=$routed"
            )
        } else {
            @Suppress("DEPRECATION")
            val devices = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            // Before Android 12, A2DP signals a connected headset; start SCO to open its mic.
            val bluetooth = devices.any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }
            @Suppress("DEPRECATION")
            if (bluetooth) audioManager.startBluetoothSco() else audioManager.stopBluetoothSco()
            @Suppress("DEPRECATION")
            audioManager.isSpeakerphoneOn = !bluetooth && !devices.any {
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    it.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
                    // The same devices as for Android 12 above.
                    it.type == AudioDeviceInfo.TYPE_USB_DEVICE ||
                    it.type == AudioDeviceInfo.TYPE_HEARING_AID
            }
        }
    }

    @SuppressLint("NewApi")
    private fun activateCommunicationRoute() {
        communicationRouteActive = true
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
        updateAudioRouting()
    }

    @SuppressLint("NewApi")
    private fun releaseCommunicationRoute() {
        communicationRouteActive = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audioManager.isSpeakerphoneOn = false
            @Suppress("DEPRECATION")
            audioManager.stopBluetoothSco()
        }
        audioManager.mode = AudioManager.MODE_NORMAL
    }

    /**
     * Give the complete communication session back once we are neither
     * recording nor playing. Focus pauses the user's music, while
     * MODE_IN_COMMUNICATION and the selected communication device can leave a
     * Bluetooth headset on its narrow-band call route after capture stops.
     *
     * Does nothing while something is recorded or played, or after the engine
     * was closed. Otherwise the focus goes first, then the player is paused,
     * then the route is released. The player itself stays:
     * [acquireAudioSessionIfNeeded] takes everything back when there is
     * something to play again.
     */
    @SuppressLint("NewApi")
    fun releaseAudioSession() {
        synchronized(lock) {
            if (closed || isRecording || isPlaying) {
                return
            }
            audioFocusRequest?.let { request ->
                audioManager.abandonAudioFocusRequest(request)
                audioFocusRequest = null
            }
            pausePlayer()
            releaseCommunicationRoute()
        }
    }

    /**
     * Pauses the player and keeps the sound that it already has. A player in a
     * state that cannot be paused only leaves a line in Android's log, because
     * callers use this on the way to releasing something else, which has to
     * happen in any case.
     */
    private fun pausePlayer() {
        attempt("pause the player") { audioTrack.pause() }
    }

    /**
     * Take the audio session back before playing, mirroring iOS `activateAudioSessionIfNeeded()`.
     *
     * `releaseAudioSession()` abandons focus and pauses the track once we go idle, so a playback
     * turn that starts after that release has to reclaim both. Without this, the assistant's
     * response plays with no focus held and competes with whatever the user is listening to.
     * A null [audioFocusRequest] is what "we released" looks like, so it is the guard against
     * re-requesting focus mid-turn.
     *
     * Focus is best effort here, and deliberately not fatal. `playPCMData` is fire-and-forget
     * from JS — `playAudio()` settles on a duration timer, not on a native ack — so refusing to
     * queue would report a chunk as played that nobody heard. Playing unfocused is what this
     * path did before the session was ever released, and it is the better failure. Leaving the
     * request outstanding instead of abandoning it is also what lets a delayed grant arrive
     * later through the listener, which is the point of `setAcceptsDelayedFocusGain(true)`.
     */
    @SuppressLint("NewApi")
    private fun acquireAudioSessionIfNeeded() {
        if (audioFocusRequest != null) {
            return
        }
        activateCommunicationRoute()
        requestAudioFocus()
        if (::audioTrack.isInitialized) {
            audioTrack.play()
        }
    }

    /**
     * Asks Android for the sound, for this app alone and for a limited time.
     *
     * An older request is given up first, so that at most one is outstanding.
     * The new one is remembered before Android is asked, and stays remembered
     * when the answer is "delayed" or "no": Android may still grant a delayed
     * one later, through the listener. The listener ignores news about a
     * request that has been replaced, and news that comes after the engine was
     * closed.
     *
     * A grant also ends a pause that another app had caused, and JavaScript is
     * told.
     *
     * @return true if the sound is ours now. After false, the caller decides
     *   whether to go on without it.
     */
    @SuppressLint("NewApi")
    private fun requestAudioFocus(): Boolean {
        audioFocusRequest?.let { request ->
            audioManager.abandonAudioFocusRequest(request)
            audioFocusRequest = null
        }

        // The listener has to compare itself with its own request, which does
        // not exist yet while it is being built.
        lateinit var focusRequest: AudioFocusRequest
        focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAcceptsDelayedFocusGain(true)
                .setOnAudioFocusChangeListener { focusChange ->
                    synchronized(lock) {
                        if (!closed && audioFocusRequest === focusRequest) onFocusChanged(focusChange)
                    }
                }
                .build()

        audioFocusRequest = focusRequest
        val result = audioManager.requestAudioFocus(focusRequest)

        if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            playbackPaused = false
            reportPaused()
            return true
        }

        Log.w("AudioEngine", "Audio focus request was not granted: $result")
        return false
    }

    /**
     * Reacts to another app that takes the sound or gives it back. Called with
     * [lock] held, and only for the current request.
     *
     * - Lost for good, for example to a music app: a conversation ends
     *   completely, and so does sound that plays without a recording, since
     *   that counts as one. A dictation goes on recording; its focus and any
     *   playback end. See [handleAudioFocusBlocked].
     * - Lost for a moment: a conversation pauses and keeps its request, because
     *   Android gives the focus back afterwards. A dictation goes on recording
     *   as after a loss for good, and gives its request up.
     * - Given back: a paused conversation goes on.
     * - Lost to something that is content with quieter sound, such as a
     *   navigation prompt: nothing is done here.
     *
     * @param focusChange one of Android's `AUDIOFOCUS_` values.
     */
    private fun onFocusChanged(focusChange: Int) {
        when (focusChange) {
            AudioManager.AUDIOFOCUS_GAIN -> {
                Log.d("AudioEngine", "Audio focus gained")
                resumePausedPlayback()
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                Log.d("AudioEngine", "Audio focus lost")
                handleAudioFocusBlocked("another app took the sound for good")
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                Log.d("AudioEngine", "Audio focus lost transiently")
                // Android gives the focus back afterwards, for example when a
                // phone call ends, so keep the request and only pause the sound.
                if (captureMode == CaptureMode.CONVERSATION) {
                    pausePlaybackForFocus()
                } else {
                    handleAudioFocusBlocked("another app took the sound for a moment")
                }
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                Log.d("AudioEngine", "Audio focus duck requested")
            }
        }
    }

    /**
     * Pauses a conversation while another app has the sound.
     *
     * The microphone is not closed, because Android may refuse to open it again
     * with the screen off. Its sound is thrown away instead, by
     * [startMicSampleTap], which looks at [playbackPaused]. Both levels go to
     * zero, so that the chat does not show a voice that nobody hears, and
     * JavaScript is told of the pause. Sound that arrives meanwhile stays in
     * the queue.
     */
    private fun pausePlaybackForFocus() {
        playbackPaused = true
        pausePlayer()
        onInputVolumeCallback?.invoke(0.0F)
        onOutputVolumeCallback?.invoke(0.0F)
        reportPaused()
    }

    /**
     * Whether another app holds the sound, and Android gives it back to the
     * pending request. While that is so, nobody may ask for focus again: the
     * new request would replace the pending one, and during a phone call it
     * would be refused.
     */
    private fun waitsForFocus() = playbackPaused && audioFocusRequest != null

    /**
     * Goes on after [pausePlaybackForFocus], once Android has given the sound
     * back.
     *
     * Playback starts before the route is chosen again, and a player that fails
     * to start does not keep the route and JavaScript from hearing that the
     * pause is over. If the microphone is still taken, [reportPaused] keeps the
     * call marked as paused until that ends too. Does nothing if there was no
     * pause.
     */
    private fun resumePausedPlayback() {
        if (!playbackPaused) return
        playbackPaused = false
        attempt("go on playing") { audioTrack.play() }
        // The other app may have moved the sound to a different device.
        activateCommunicationRoute()
        reportPaused()
    }

    /**
     * Deals with a focus that is lost for good, or was refused.
     *
     * A dictation loses only its focus and what was playing, and goes on
     * recording. For a conversation, everything ends: the recording, the focus,
     * the route and the queued sound. JavaScript then hears "blocked", which
     * ends the call with a message.
     *
     * The pause flag is cleared first. Otherwise the engine would still count
     * as paused, with no request left that could end the pause.
     *
     * @param cause why the focus is gone, in the words of the log. JavaScript gets
     *   it together with "blocked".
     */
    private fun handleAudioFocusBlocked(cause: String) {
        playbackPaused = false
        reportPaused()
        // Focus governs playback. Dictation keeps its AudioRecord alive; Android's
        // recording configuration reports real input silencing and restores it after calls.
        if (captureMode == CaptureMode.DICTATION) {
            stopPlayback()
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
            return
        }
        if (isRecording) {
            stopRecording()
        }
        audioFocusRequest?.let { request ->
            audioManager.abandonAudioFocusRequest(request)
            audioFocusRequest = null
        }
        pausePlayer()
        releaseCommunicationRoute()
        stopPlayback()
        isRecordingBeforePause = false
        onOutputVolumeCallback?.invoke(0.0F)
        onAudioInterruptionCallback?.invoke("blocked", cause)
    }

    /**
     * Opens the microphone with [startRecorder], and gives everything back if
     * that fails.
     *
     * The failure is noted with the error's class and the capture mode. Then the
     * recorder and its two effects are released, and the route and the audio
     * focus are given back, unless something still plays. Otherwise the person's
     * music would stay paused, and their headphones on the narrow sound of a
     * phone call, for a microphone that never opened.
     *
     * @param requestFocus false when a dictation comes back to the front; see
     *   [startRecorder].
     * @return false if a conversation did not get the focus. The microphone is
     *   then closed.
     * @throws RuntimeException the error of [startRecorder], once everything is
     *   given back. The caller tells the person.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun startRecording(requestFocus: Boolean = true): Boolean =
        try {
            startRecorder(requestFocus)
        } catch (e: RuntimeException) {
            NativeNotes.keep(
                "the microphone could not start",
                "error" to e.javaClass.name,
                "mode" to captureMode.name,
            )
            attempt("release the recorder") { if (::audioRecord.isInitialized) audioRecord.release() }
            echoCanceler?.release()
            echoCanceler = null
            noiseSuppressor?.release()
            noiseSuppressor = null
            // The last steps come after recording has begun, and
            // releaseAudioSession gives nothing back while that seems to go on.
            isRecording = false
            releaseAudioSession()
            throw e
        }

    /**
     * Opens the microphone and starts to pass on what it hears.
     *
     * In order: take the route and the focus, create the recorder, switch on
     * echo cancelling and noise suppression if the phone has them, start to
     * record, and start the thread that reads. The route comes first because it
     * decides which microphone Android opens. The "voice communication" source
     * and the echo canceller keep the model from hearing its own voice from the
     * loudspeaker.
     *
     * Refused focus ends a conversation before it starts, but a dictation
     * records without it. While another app only borrows the sound, route and
     * focus are left alone; see [waitsForFocus].
     *
     * @param requestFocus false when a dictation comes back to the front, so
     *   that music which was started meanwhile goes on.
     * @return false if a conversation did not get the focus. The microphone is
     *   then closed.
     * @throws RuntimeException if Android has no recorder for us, usually
     *   because another app uses the microphone. The route and the focus are
     *   still held then, and [startRecording] gives them back.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    @SuppressLint("MissingPermission")
    private fun startRecorder(requestFocus: Boolean): Boolean {
        // Asking again during a phone call is refused, which would end the conversation.
        if (!waitsForFocus()) {
            activateCommunicationRoute()
            if (requestFocus && !requestAudioFocus()) {
                handleAudioFocusBlocked("another app would not share the sound")
                if (captureMode == CaptureMode.CONVERSATION) return false
            }
        }

        val bufferSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT)
        audioRecord = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            SAMPLE_RATE,
            CHANNEL_CONFIG,
            AUDIO_FORMAT,
            bufferSize
        )

        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
            audioRecord.release()
            throw RuntimeException("Audio Record can't initialize!")
        }

        if (AcousticEchoCanceler.isAvailable()){
            echoCanceler = AcousticEchoCanceler.create(audioRecord.audioSessionId)
            if (echoCanceler != null) {
                echoCanceler?.enabled = true
                Log.i("AudioEngine", "Echo Canceler enabled")
            }
        }

        if (NoiseSuppressor.isAvailable()){
            noiseSuppressor = NoiseSuppressor.create(audioRecord.audioSessionId)
            if (noiseSuppressor != null) {
                noiseSuppressor?.enabled = true
                Log.i("AudioEngine", "Noise Suppressor enabled")
            }
        }

        audioRecord.startRecording()
        isRecording = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // The microphone can be taken from the start, for example when the
            // call begins during a phone call. The callback only reports
            // changes.
            setCaptureSilenced(audioRecord.activeRecordingConfiguration?.isClientSilenced ?: false)
        }
        startMicSampleTap(audioRecord)
        return true
    }

    /**
     * Remembers whether Android feeds us silence instead of the microphone. On
     * a change, the input level goes to zero if it was taken, and JavaScript
     * hears about the pause through [reportPaused].
     *
     * @param silenced true while another app has the microphone.
     */
    private fun setCaptureSilenced(silenced: Boolean) {
        if (captureSilenced == silenced) return
        captureSilenced = silenced
        if (silenced) onInputVolumeCallback?.invoke(0.0F)
        reportPaused()
    }

    /**
     * Tells JavaScript when a pause begins or ends.
     *
     * Losing the sound and losing the microphone are one pause to the person,
     * but Android reports them separately, seconds apart and in any order. So
     * the call counts as paused while either is missing, and only a change of
     * that is sent, as "capture_paused" or "capture_resumed". Which of the two
     * is missing goes along as the cause, for the log.
     */
    private fun reportPaused() {
        val paused = captureSilenced || playbackPaused
        if (reportedPaused == paused) return
        reportedPaused = paused
        onAudioInterruptionCallback?.invoke(
            if (paused) "capture_paused" else "capture_resumed",
            "microphone silenced: $captureSilenced, sound taken: $playbackPaused",
        )
    }

    /**
     * Reads the microphone on its own thread until the recording ends, and
     * passes on each piece of up to 1,024 bytes (about 21 milliseconds) with
     * its loudness.
     *
     * The loop belongs to one recorder and stops when that one is replaced or
     * closed. It checks again after each read, because a read can wait while
     * the recording is stopped. Without [lock], since the read blocks, and
     * everybody else would have to wait for it. What is heard during a pause is
     * read and thrown away, so that the recorder does not overflow.
     *
     * An error, such as a recorder that Android has ended, closes the recording
     * on the main thread, gives the session back if nothing is playing, and
     * tells JavaScript "blocked". If the recorder was closed on purpose
     * meanwhile, the error is only the end of that and is ignored.
     *
     * @param recorder the recorder to read, which must have been started.
     */
    private fun startMicSampleTap(recorder: AudioRecord){
        executorServiceMicrophone.execute {
            val buffer = ByteArray(1024)
            try {
                while (isRecording && audioRecord === recorder) {
                    val read = recorder.read(buffer, 0, buffer.size)
                    if (!isRecording || audioRecord !== recorder) break
                    if (read < 0) throw IllegalStateException("AudioRecord read failed: $read")
                    // Android can take seconds to silence the microphone after a phone call is
                    // answered. The call is not meant for the model, so stop as soon as focus goes.
                    if (read > 0 && !captureSilenced && !playbackPaused) {
                        val data = buffer.copyOf(read)
                        micEvents += 1
                        micBytes += data.size.toLong()
                        flushBridgeStats("mic")
                        val micVolume = calculateRMSLevel(data)
                        onInputVolumeCallback?.invoke(micVolume)
                        onMicDataCallback?.invoke(data)
                    }
                }
                Log.d("AudioEngine", "Mic sample tap stopped.")
            }catch (e: Exception){
                Log.e("AudioEngine", "Error reading mic sample data", e)
                mainHandler.post {
                    synchronized(lock) {
                        if (!closed && isRecording && audioRecord === recorder) {
                            stopRecording()
                            releaseAudioSession()
                            onAudioInterruptionCallback?.invoke("blocked", "the microphone stopped working: ${e.javaClass.simpleName}")
                        }
                    }
                }
            }
        }
    }

    /**
     * Closes the microphone and its echo and noise filters. Does nothing if it
     * is not open.
     *
     * [isRecording] is cleared first, which ends the reading thread. A pause
     * that came only from the microphone is over with it, so that is reported
     * too, and the input level goes to zero. Focus and route stay, because a
     * conversation can be muted and still play; see [releaseAudioSession].
     */
    private fun stopRecording() {
        if (!isRecording) return
        isRecording = false
        // Android may have taken the microphone away already. Release it in any case.
        attempt("stop the microphone") {
            if (audioRecord.recordingState == AudioRecord.RECORDSTATE_RECORDING) audioRecord.stop()
        }
        audioRecord.release()
        echoCanceler?.release()
        echoCanceler = null
        noiseSuppressor?.release()
        noiseSuppressor = null
        setCaptureSilenced(false)
        onInputVolumeCallback?.invoke(0.0F)
    }

    /**
     * Opens the microphone for speech that becomes text, without a
     * conversation.
     *
     * The kind of use is set before the microphone opens, because it decides
     * what a refused or lost focus means. A microphone that is already open is
     * left as it is.
     *
     * @return whether it records now. False after [tearDown].
     * @throws RuntimeException as [startRecording] does.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    fun startDictation(): Boolean {
        synchronized(lock) {
            if (closed) return false
            isRecordingBeforePause = false
            if (isRecording) return true
            captureMode = CaptureMode.DICTATION
            return startRecording()
        }
    }

    /**
     * Switches the microphone of a conversation on or off. This is also how a
     * call is muted.
     *
     * Muting closes the microphone but keeps focus, route and player, so that
     * the answer can still be heard. Either way, a recording that
     * [pauseRecordingAndPlayer] remembered is forgotten: the newest wish
     * counts.
     *
     * @param value true to record.
     * @return whether it records now, which is false if Android refuses the
     *   sound, or after [tearDown].
     * @throws RuntimeException as [startRecording] does.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    fun toggleRecording(value: Boolean): Boolean {
        synchronized(lock) {
            // A finished call must not open the microphone again.
            if (closed) return false
            isRecordingBeforePause = false
            if (value == isRecording) return isRecording

            if (value) {
                captureMode = CaptureMode.CONVERSATION
                return startRecording()
            }
            stopRecording()
            return false
        }
    }

    /**
     * Adds sound to the end of what is playing, and starts to play if nothing
     * is. Returns at once.
     *
     * The audio session is taken back first if it had been released. While
     * another app has the sound, the piece only waits in the queue. One
     * playback thread at a time empties the queue: [isPlaying] says that there
     * is one, and it is cleared under the same lock, so no piece can be added
     * that nobody plays.
     *
     * @param data 16-bit mono samples at 24 kHz. Empty data is ignored, and so
     *   is everything after [tearDown].
     */
    @SuppressLint("NewApi")
    fun playPCMData(data: ByteArray) {
        synchronized(lock) {
            if (closed || data.isEmpty()) return
            acquireAudioSessionIfNeeded()
            if (!playbackPaused) audioTrack.play()
            audioSampleQueue.add(data)
            if (isPlaying) return
            isPlaying = true
            val generation = playbackGeneration
            executorServicePlayback.execute { playAudioFromSampleQueue(generation) }
        }
    }

    /**
     * Empties the queue into the player, on the playback thread, and ends when
     * there is nothing left.
     *
     * Each round of [playbackGeneration] has its own run. [stopPlayback] starts
     * a new round, which makes this one end before it writes anything more.
     * That is why the number is checked again under the lock before every
     * write.
     *
     * The player takes only as much as fits. When it is full, which a paused
     * one soon is, it takes nothing, and the thread tries again after 5
     * milliseconds. So a pause needs no code of its own here: the sound simply
     * waits.
     *
     * The output level is reported after each piece, and zero at the end. An
     * error stops playback on the main thread and tells JavaScript "blocked",
     * unless a newer round has begun.
     *
     * @param generation the round this run belongs to.
     */
    private fun playAudioFromSampleQueue(generation: Int) {
        try {
            while (true) {
                val data = synchronized(lock) {
                    if (closed || generation != playbackGeneration) return
                    val next = audioSampleQueue.poll()
                    if (next == null) {
                        isPlaying = false
                        onOutputVolumeCallback?.invoke(0.0F)
                        return
                    }
                    next
                }
                var offset = 0
                while (offset < data.size) {
                    val written = synchronized(lock) {
                        if (closed || generation != playbackGeneration) return
                        // Nonblocking writes let interruption flush atomically, without a
                        // queued writer putting old speech back after the flush.
                        audioTrack.write(data, offset, data.size - offset, AudioTrack.WRITE_NON_BLOCKING)
                    }
                    if (written < 0) throw IllegalStateException("AudioTrack write failed: $written")
                    offset += written
                    if (written == 0) Thread.sleep(5)
                }
                synchronized(lock) {
                    if (!closed && generation == playbackGeneration) {
                        onOutputVolumeCallback?.invoke(calculateRMSLevel(data))
                    }
                }
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } catch (e: Exception) {
            Log.e("AudioEngine", "Error playing audio", e)
            mainHandler.post {
                synchronized(lock) {
                    if (!closed && generation == playbackGeneration) {
                        stopPlayback()
                        onAudioInterruptionCallback?.invoke("blocked", "the player stopped working: ${e.javaClass.simpleName}")
                    }
                }
            }
        }
    }

    /**
     * Switches the echo canceller and the noise suppressor off or on for the
     * current recording. Without a recording, or on a phone that has neither,
     * nothing happens, and the next recording starts with both on.
     *
     * @param bypass true to get the sound as the microphone hears it.
     */
    fun bypassVoiceProcessing(bypass: Boolean) {
        synchronized(lock) {
            echoCanceler?.enabled = !bypass
            noiseSuppressor?.enabled = !bypass
        }
    }

    /**
     * Closes the microphone and pauses the player, and remembers whether the
     * microphone was open, for [resumeRecordingAndPlayer]. Focus and route
     * stay.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    fun pauseRecordingAndPlayer() {
        synchronized(lock) {
            if (closed) return
            isRecordingBeforePause = isRecording
            stopRecording()
            pausePlayer()
        }
    }

    /**
     * Goes on with what [pauseRecordingAndPlayer] stopped. Does nothing after
     * [tearDown]; [resumeWhatWasLive] has the rules.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    fun resumeRecordingAndPlayer() {
        synchronized(lock) {
            if (!closed) resumeWhatWasLive()
        }
    }

    /**
     * Opens the microphone again if it was open, and starts the player again if
     * there is something to play. Called with [lock] held.
     *
     * If the microphone was open, it is opened with new focus for a
     * conversation, and without focus for a dictation. If only sound was
     * playing, route and focus are taken again, and without focus everything
     * ends as in [handleAudioFocusBlocked]. While another app borrows the
     * sound, nothing is asked for and nothing plays: the pending request brings
     * it back.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun resumeWhatWasLive() {
        val wasRecordingBeforePause = isRecordingBeforePause
        // Only take the session back if something was actually live when we backgrounded. The
        // activity lifecycle listener calls this on every onResume, so requesting
        // AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE unconditionally re-paused the user's music every
        // time the app came to the foreground — the exact symptom this change exists to remove.
        if (!wasRecordingBeforePause && !isPlaying) {
            return
        }
        isRecordingBeforePause = false
        if (wasRecordingBeforePause) {
            // Returning from music controls must not pause music the user explicitly resumed.
            if (!startRecording(requestFocus = captureMode == CaptureMode.CONVERSATION)) return
        } else if (!waitsForFocus()) {
            activateCommunicationRoute()
            if (!requestAudioFocus()) {
                handleAudioFocusBlocked("another app kept the sound when the app came back")
                return
            }
        }
        if (captureMode == CaptureMode.CONVERSATION && !playbackPaused) audioTrack.play()
    }

    /**
     * Silences the player at once and throws away what has not been heard, for
     * example because the person started to speak.
     *
     * The new [playbackGeneration] ends the playback thread, and the queue and
     * the player's own buffer are emptied, so that no rest of the old answer is
     * heard later. The next [playPCMData] starts to play again.
     */
    fun stopPlayback() {
        synchronized(lock) {
            if (closed) return
            playbackGeneration++
            audioSampleQueue.clear()
            audioTrack.pause()
            audioTrack.flush()
            isPlaying = false
            onOutputVolumeCallback?.invoke(0.0F)
        }
    }

    /**
     * Pauses the sound and keeps the rest of it for [resumePlayback]. The queue
     * stays, and sound that arrives meanwhile starts the player again.
     */
    fun pausePlayback() {
        synchronized(lock) {
            if (!closed) pausePlayer()
        }
        Log.d("AudioEngine", "Playback paused")
    }

    /**
     * Plays on after [pausePlayback], and takes the audio session back first if
     * it had been released. While another app has the sound for a moment, the
     * player stays silent, which is noted: [resumePausedPlayback] starts it once
     * Android gives the sound back. Does nothing after [tearDown].
     */
    @SuppressLint("NewApi")
    fun resumePlayback() {
        synchronized(lock) {
            if (closed) return
            acquireAudioSessionIfNeeded()
            // Another app has the sound for a moment. It goes on by itself once Android gives it back.
            if (playbackPaused) NativeNotes.keep("playing waits for another app's sound")
            else audioTrack.play()
        }
        Log.d("AudioEngine", "Playback resumed")
    }

    /**
     * Ends the engine for good and gives everything back to Android:
     * microphone, player, route, focus, listeners and threads. A second call
     * does nothing.
     *
     * The microphone goes first, because it matters most to the person that it
     * is off. Then the sound stops, while the engine is not yet marked as
     * closed, since [stopPlayback] does nothing after that. From `closed` on,
     * listeners and threads that wait for the lock leave without touching
     * anything. Listeners and threads are removed outside the lock, so that a
     * thread which is waiting for it can end.
     */
    @SuppressLint("NewApi")
    fun tearDown() {
        synchronized(lock) {
            if (closed) return
            // One failing step must not leave the microphone, focus or route with a finished call.
            attempt("stop recording") { stopRecording() }
            attempt("stop playback") { stopPlayback() }
            closed = true
            attempt("release the player") {
                audioTrack.stop()
                audioTrack.release()
            }
            attempt("release the route") { releaseCommunicationRoute() }
            audioFocusRequest?.let { request ->
                audioManager.abandonAudioFocusRequest(request)
            }
            audioFocusRequest = null
        }
        audioManager.unregisterAudioDeviceCallback(deviceCallback)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            audioManager.unregisterAudioRecordingCallback(recordingCallback)
        }
        executorServiceMicrophone.shutdownNow()
        executorServicePlayback.shutdownNow()
    }


    /**
     * Runs one step of closing something, and only logs it if it fails, so that
     * the steps after it still run. Android's sound classes throw when they are
     * already stopped or released, which is what the step wanted anyway.
     *
     * @param step what is being done, to complete "Could not ..." in Android's
     *   log.
     * @param action the step. Only a RuntimeException is caught.
     */
    private fun attempt(step: String, action: () -> Unit) {
        try {
            action()
        } catch (e: RuntimeException) {
            Log.w("AudioEngine", "Could not $step", e)
        }
    }

    private fun calculateRMSLevel(buffer: ByteArray): Float {
        val epsilon = 1e-5f // To avoid log(0)

        // Convert ByteArray to FloatArray by treating each pair of bytes as a single 16-bit PCM sample
        val floatBuffer = FloatArray(buffer.size / 2)
        for (i in floatBuffer.indices) {
            // Combine two bytes into a 16-bit signed integer
            val sample = ((buffer[i * 2].toInt() and 0xff) or (buffer[i * 2 + 1].toInt() shl 8)).toShort()
            // Normalize sample to -1.0 to 1.0 range for FloatArray
            floatBuffer[i] = sample / 32768.0f
        }

        // Calculate RMS value
        val rmsValue = kotlin.math.sqrt(floatBuffer.fold(0f) { acc, sample -> acc + sample * sample } / floatBuffer.size)

        // Convert to decibels
        val dbValue = 20 * kotlin.math.log10(maxOf(rmsValue, epsilon))

        // Normalize decibel value to 0-1 range
        // Assuming minimum audible is -80dB and maximum is 0dB
        val minDb = -80.0f
        val normalizedValue = maxOf(0.0f, minOf(1.0f, (dbValue - minDb) / kotlin.math.abs(minDb)))

        // Optional: Apply exponential factor to push smaller values down
        val expFactor = 2.0f // Adjust this value to change the curve
        val adjustedValue = normalizedValue.pow(expFactor)

        return adjustedValue
    }

}
