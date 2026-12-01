import type { ShaderDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import React, { useEffect, useState } from "react";

/**
 * A shader's still picture, from graphty-element's `shaders.thumbnail`, for every shader alike: a
 * built-in's supplied picture and a custom shader's drawn one (the element draws a shader that
 * supplies none). An empty box while there is none, or when the element says why it cannot draw it.
 * @param props - Component props
 * @param props.session - the element's session.
 * @param props.descriptor - the shader, or undefined for none.
 * @param props.className - the picture's class.
 * @returns the picture.
 */
export function ShaderPicture({
    session,
    descriptor,
    className,
}: Readonly<{
    session: GraphSession;
    descriptor: ShaderDescriptor | undefined;
    className: string;
}>): React.JSX.Element {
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
    const src = supplied ?? (drawn?.id === id ? drawn?.url : undefined);
    return src === undefined ? (
        <span className={className} aria-hidden />
    ) : (
        <img className={className} src={src} alt="" />
    );
}
