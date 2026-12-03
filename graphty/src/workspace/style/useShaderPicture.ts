import type { ShaderDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { useEffect, useState } from "react";

/**
 * A shader's still picture address: the one it supplies, or the one graphty-element draws for it.
 * @param session - the element's session.
 * @param descriptor - the shader, or undefined for none.
 * @returns the picture's address, or undefined while there is none.
 */
export function useShaderPicture(session: GraphSession, descriptor: ShaderDescriptor | undefined): string | undefined {
    const id = descriptor?.id;
    const supplied = descriptor?.thumbnail;
    // on reload: fresh: read: drawn again by graphty-element
    const [drawn, setDrawn] = useState<{ id: string; url: string } | undefined>(undefined);
    useEffect(() => {
        // A supplied picture is what the element would hand back; only a shader without one is drawn.
        if (id === undefined || supplied !== undefined) {
            return undefined;
        }
        let live = true;
        let url: string | undefined;
        // ponytail: drawn once per id while mounted; a shader's text edited under the same id keeps
        // the old picture until the tile mounts again.
        session.shaders.thumbnail(id).then(
            (picture) => {
                if (live && picture instanceof Blob) {
                    url = URL.createObjectURL(picture);
                    setDrawn({ id, url });
                }
            },
            () => undefined,
        );
        return () => {
            live = false;
            if (url !== undefined) {
                URL.revokeObjectURL(url);
            }
        };
    }, [session, id, supplied]);
    return supplied ?? (drawn?.id === id ? drawn?.url : undefined);
}
