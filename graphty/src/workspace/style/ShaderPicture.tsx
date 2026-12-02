import type { ShaderDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import React from "react";

import { useShaderPicture } from "./useShaderPicture";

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
    const src = useShaderPicture(session, descriptor);
    return src === undefined ? (
        <span className={className} aria-hidden />
    ) : (
        <img className={className} src={src} alt="" />
    );
}
