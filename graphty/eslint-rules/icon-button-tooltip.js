// @ts-check
/**
 * @file icon-button-tooltip: every icon button shows a hover tooltip.
 *
 * The owner's input rule (2026-11-27: "none of the button groups have tool tips, do we have a style input rule that
 * says buttons must have tooltips?", design/ui/input-rules.md): a button drawn as an icon names itself in a hover
 * tooltip. This rule reports an `ActionIcon` (Mantine's or compact-mantine's) that sits in no `Tooltip` and carries no
 * native `title`. A button group's options get theirs from compact-mantine's `SegmentedControl`, whose types require a
 * `tooltip` on an option that is not plain words. The rendered check is `untippedButtons` in src/test/input-rules.ts.
 *
 * A button that gets its tooltip from its caller (a component that wraps an ActionIcon and is itself wrapped in a
 * Tooltip where it is used) says so with an eslint-disable comment naming that caller.
 */

/**
 * A JSX element name as written: `Tooltip`, `Menu.Target`; undefined for a namespaced name.
 * @param {any} name - the JSX name node, if any.
 * @returns {string | undefined} the name.
 */
function nameOf(name) {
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

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
    meta: {
        type: "problem",
        docs: { description: "every icon button sits in a Tooltip or carries a title (design/ui/input-rules.md)" },
        schema: [],
        messages: {
            untipped:
                "An icon button shows a hover tooltip (design/ui/input-rules.md, owner 2026-11-27): wrap this ActionIcon in a Tooltip that names what it does.",
        },
    },
    create(context) {
        /** Local names of ActionIcon and Tooltip, from Mantine or compact-mantine. */
        const icons = new Set();
        const tooltips = new Set();

        /**
         * Whether a node sits in the children of a Tooltip (not in one of its props).
         * @param {any} node - the JSX element.
         * @returns {boolean} whether it does.
         */
        const inTooltip = (node) => {
            let at = node.parent;
            while (at !== null && at !== undefined) {
                const name = nameOf(at.type === "JSXElement" ? at.openingElement.name : undefined);
                // A library Tooltip, or an app wrapper named for one (TargetTooltip).
                if (name !== undefined && (tooltips.has(name) || /^[A-Z]\w*Tooltip$/.test(name))) {
                    return true;
                }
                // In a prop: the element whose prop holds the button does not wrap it, so climb past it.
                at = at.type === "JSXAttribute" ? at.parent.parent.parent : at.parent;
            }
            return false;
        };

        return {
            ImportDeclaration(node) {
                const source = node.source.value;
                if (
                    typeof source !== "string" ||
                    !(source.startsWith("@mantine/") || source === "@graphty/compact-mantine")
                ) {
                    return;
                }
                for (const specifier of node.specifiers) {
                    if (specifier.type !== "ImportSpecifier") {
                        continue;
                    }
                    const imported =
                        specifier.imported.type === "Identifier"
                            ? specifier.imported.name
                            : String(specifier.imported.value);
                    if (imported === "ActionIcon") {
                        icons.add(specifier.local.name);
                    } else if (imported === "Tooltip") {
                        tooltips.add(specifier.local.name);
                    }
                }
            },
            /**
             * Reports an ActionIcon with no Tooltip around it and no title.
             * @param {any} node - the JSX opening element (no estree type).
             */
            JSXOpeningElement(node) {
                if (!icons.has(nameOf(node.name))) {
                    return;
                }
                // A native title is the browser's own tooltip; a button hidden from everyone holds a place only.
                const titled = node.attributes.some(
                    (/** @type {any} */ attribute) =>
                        attribute.type === "JSXAttribute" &&
                        (attribute.name.name === "title" || attribute.name.name === "aria-hidden"),
                );
                if (!titled && !inTooltip(node.parent)) {
                    context.report({ node, messageId: "untipped" });
                }
            },
        };
    },
};

export default rule;
