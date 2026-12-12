/**
 * Enter VR or AR: The Mode tool enters and exits an immersive session.
 * The app has Enter VR and Enter AR commands, but headless Chromium has no WebXR device, so they are disabled
 * ("Not available") and this case stays pending. Replace it with a walk through the UI once the test browser has an
 * emulated WebXR device.
 */
export default {
    id: "enter-vr-or-ar",
    name: "Enter VR or AR",
    cases: [
        {
            name: "Enter VR or AR",
            pending: [
                {
                    step: 1,
                    action: "The Mode tool enters and exits an immersive session.",
                    reason: "WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
                },
            ],
        },
    ],
};
