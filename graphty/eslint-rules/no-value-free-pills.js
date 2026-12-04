// @ts-check
/**
 * @file no-value-free-pills: a pill or badge must do something.
 *
 * The owner's rule (2026-11-17): "you are using pills too much in ways that don't add any value." A name, a count, a
 * column, a fact or a label is written as text (with its glyph, when it has one), never wrapped in a pill. Mantine's
 * `Badge` and `Pill` are allowed only where the pill is the control or the status:
 *
 * - a pill a reader removes or presses (`withRemoveButton`, `onRemove`, `onClick`), or one rendered as a button;
 * - a status dot (`variant="dot"`): the header's autosave, site and WebGPU chips.
 *
 * Mantine's `Chip` is a toggle input, so it is always a control and the rule leaves it alone. A deliberate exception
 * (a state marker such as a source's "Ref") carries an eslint-disable comment that says why.
 */

/** The pill components the rule governs, by their name in `@mantine/core`. */
const PILLS = new Set(["Badge", "Pill"]);

/** Props that make a pill a control. */
const CONTROL_PROPS = new Set(["withRemoveButton", "onRemove", "onClick"]);

/**
 * The string value of a JSX attribute, when it is a literal.
 * @param {any} attribute - the JSX attribute.
 * @returns {string | undefined} the value.
 */
function literal(attribute) {
    const value = attribute.value;
    if (value?.type === "Literal") {
        return String(value.value);
    }
    if (value?.type === "JSXExpressionContainer" && value.expression.type === "Literal") {
        return String(value.expression.value);
    }
    return undefined;
}

/**
 * Whether a pill's props make it a control or a status.
 * @param {any[]} attributes - the opening element's attributes.
 * @returns {boolean} whether it does.
 */
function earnsIts(attributes) {
    for (const attribute of attributes) {
        if (attribute.type === "JSXSpreadAttribute") {
            // Props the rule cannot see: give it the benefit of the doubt.
            return true;
        }
        const name = attribute.name.type === "JSXIdentifier" ? attribute.name.name : undefined;
        if (name === undefined) {
            continue;
        }
        if (CONTROL_PROPS.has(name)) {
            return true;
        }
        if (name === "variant" && literal(attribute) === "dot") {
            return true;
        }
        if (name === "component" && literal(attribute) === "button") {
            return true;
        }
    }
    return false;
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
    meta: {
        type: "problem",
        docs: { description: "a Badge or Pill is a control or a status, never decoration around a name or a value" },
        schema: [],
        messages: {
            valueFree:
                '`{{name}}` wraps a name or a value in a pill that does nothing (owner, 2026-11-17: no pills that add no value). Write it as text, with its glyph if it has one. A pill is allowed only as a control (withRemoveButton, onRemove, onClick) or a status dot (variant="dot").',
        },
    },
    create(context) {
        /** Local name -> the `@mantine/core` pill it stands for. */
        const locals = new Map();
        return {
            ImportDeclaration(node) {
                if (node.source.value !== "@mantine/core" || /** @type {any} */ (node).importKind === "type") {
                    return;
                }
                for (const specifier of node.specifiers) {
                    if (specifier.type !== "ImportSpecifier" || /** @type {any} */ (specifier).importKind === "type") {
                        continue;
                    }
                    const imported =
                        specifier.imported.type === "Identifier"
                            ? specifier.imported.name
                            : String(specifier.imported.value);
                    if (PILLS.has(imported)) {
                        locals.set(specifier.local.name, imported);
                    }
                }
            },
            /**
             * Reports a pill that is neither a control nor a status.
             * @param {any} node - the JSX opening element (no estree type).
             */
            JSXOpeningElement(node) {
                if (node.name.type !== "JSXIdentifier") {
                    return;
                }
                const pill = locals.get(node.name.name);
                if (pill !== undefined && !earnsIts(node.attributes)) {
                    context.report({ node, messageId: "valueFree", data: { name: pill } });
                }
            },
        };
    },
};

export default rule;
