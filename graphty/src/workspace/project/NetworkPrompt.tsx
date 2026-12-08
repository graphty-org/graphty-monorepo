import { ModalFooter } from "@graphty/compact-mantine";
import type { NetworkRequest } from "@graphty/graphty-element/session";
import { Button, getDefaultZIndex, Modal, Stack, Text } from "@mantine/core";
import React, { useEffect, useState } from "react";

import {
    OPEN_PROJECT_URLS,
    readPreference,
    readProjectHosts,
    rememberProjectHost,
    writePreference,
} from "../settings/preferences";
import { useWorkspace } from "../state/WorkspaceContext";

/** What each kind of fetch is, in the question. */
const KIND_WORDS: Readonly<Record<string, string>> = {
    model: "a 3D model",
    texture: "a picture",
    source: "a data source",
    data: "a data source",
};

/**
 * The file an address names: its last path part, without its query or fragment.
 * @param url - the address.
 * @returns the file name, else the address.
 */
function fileOf(url: string): string {
    return url.split(/[?#]/)[0].split("/").pop() || url;
}

/**
 * The question before a project opens a web address it names (a model, a picture, a data
 * source): graphty-element holds every such fetch in `session.network` until it is answered, and
 * this asks the reader, one address at a time. Continue opens it (and the rest of that site, this
 * session); Cancel does not. Both "don't ask" choices are the reader's own, kept in this browser
 * and never in the project file: "Don't ask again for this project" remembers the site for the
 * element's `session.project.id`, handed back through `session.network.setProjectHosts` whenever
 * a project opens; "Don't ask again" is handed to the element on every project.
 * @returns The dialog
 */
export function NetworkPrompt(): React.JSX.Element | null {
    const { session } = useWorkspace();
    // on reload: fresh: read: the web addresses waiting for an answer are read again from graphty-element's session.network, which asks again when the project reopens
    const [waiting, setWaiting] = useState<readonly NetworkRequest[]>([]);

    useEffect(() => {
        if (session === null) {
            setWaiting([]);
            return undefined;
        }
        session.network.setPolicy(readPreference(OPEN_PROJECT_URLS));
        session.network.setProjectHosts(readProjectHosts);
        setWaiting(session.network.pending());
        const stop = session.on("network:pending", () => {
            setWaiting(session.network.pending());
        });
        return () => {
            stop();
            session.network.setProjectHosts(null);
        };
    }, [session]);

    if (session === null) {
        return null;
    }
    const request = waiting.at(0);
    const settle = (answer: () => void | Promise<void>): void => {
        void Promise.resolve(answer())
            .catch(() => undefined)
            .finally(() => {
                setWaiting(session.network.pending());
            });
    };

    return (
        <Modal
            opened={request !== undefined}
            onClose={() => {
                settle(() => {
                    if (request !== undefined) {
                        session.network.deny(request.params.id);
                    }
                });
            }}
            title="Open a web address?"
            // Asked while another dialog may be open (Load custom model's part rows): above it.
            zIndex={getDefaultZIndex("modal") + 1}
        >
            {request === undefined ? null : (
                <Stack gap="xs">
                    {request.params.by === "supplied" || request.params.by === "part" ? (
                        // A part of a model: one the reader handed it by its address (the Parts
                        // pop-over), or one the model names on another site.
                        <Text size="sm">
                            Load a part of this model from {request.params.host}? It is {fileOf(request.params.url)}.
                        </Text>
                    ) : (
                        <>
                            <Text size="sm">This project wants to open {request.params.url}. Continue?</Text>
                            <Text size="xs" c="dimmed">
                                It is {KIND_WORDS[request.params.kind] ?? "a file"} on {request.params.host}. Continue
                                opens it and anything else this project names on that site.
                            </Text>
                        </>
                    )}
                    <ModalFooter mt="md">
                        <Button
                            variant="default"
                            onClick={() => {
                                settle(() => {
                                    session.network.deny(request.params.id);
                                });
                            }}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="default"
                            onClick={() => {
                                rememberProjectHost(session.project.id, request.params.host);
                                settle(() => session.network.allow(request.params.id));
                            }}
                        >
                            Don&apos;t ask again for this project
                        </Button>
                        <Button
                            variant="default"
                            onClick={() => {
                                writePreference(OPEN_PROJECT_URLS, "allow");
                                settle(() => {
                                    session.network.setPolicy("allow");
                                });
                            }}
                        >
                            Don&apos;t ask again
                        </Button>
                        <Button
                            data-autofocus
                            onClick={() => {
                                settle(() => session.network.allow(request.params.id));
                            }}
                        >
                            Continue
                        </Button>
                    </ModalFooter>
                </Stack>
            )}
        </Modal>
    );
}
