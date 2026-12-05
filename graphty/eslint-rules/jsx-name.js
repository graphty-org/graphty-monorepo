// @ts-check
/**
 * @file The name of a JSX element as written, shared by the lint rules that look for a component by name.
 */

/**
 * A JSX element name as written: `Tooltip`, `Menu.Target`; undefined for a namespaced name or no name.
 * @param {any} name - the JSX name node, if any.
 * @returns {string | undefined} the name.
 */
export function nameOf(name) {
    if (name === undefined) {
        return undefined;
    }
    if (name.type === "JSXIdentifier") {
        return name.name;
    }
    if (name.type === "JSXMemberExpression") {
        const object = nameOf(name.object);
        return object === undefined ? undefined : `${object}.${name.property.name}`;
    }
    return undefined;
}
