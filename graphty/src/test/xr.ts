/**
 * An emulated Meta Quest 3 (IWER) as the page's WebXR runtime, so an app test enters a real
 * immersive session and drives its controllers. Install it before the element initializes: the
 * element asks the runtime which modes it supports once.
 */

import { metaQuest3, XRDevice } from "iwer";

/** An installed headset. */
export interface Headset {
    /** The emulated device, for turning controllers and pressing their buttons. */
    readonly device: XRDevice;
    /** XR frames the page's sessions have rendered so far. */
    frames(): number;
    /** Put the browser's own `navigator.xr` back. */
    uninstall(): void;
}

/**
 * Install the headset, counting the XR frames the page renders.
 * @returns it.
 */
export function installHeadset(): Headset {
    const device = new XRDevice(metaQuest3);
    // Chromium has a native navigator.xr, which IWER replaces only when forced.
    device.installRuntime({ forceInstall: true });
    const { xr } = navigator;
    if (!xr) {
        throw new Error("IWER installed no navigator.xr");
    }
    let frames = 0;
    const requestSession = xr.requestSession.bind(xr);
    xr.requestSession = async (mode: XRSessionMode, init?: XRSessionInit): Promise<XRSession> => {
        const session = await requestSession(mode, init);
        const requestFrame = session.requestAnimationFrame.bind(session);
        session.requestAnimationFrame = (callback: XRFrameRequestCallback): number =>
            requestFrame((time, frame) => {
                frames += 1;
                callback(time, frame);
            });
        return session;
    };
    return {
        device,
        frames: () => frames,
        uninstall: () => {
            device.uninstallRuntime();
        },
    };
}
