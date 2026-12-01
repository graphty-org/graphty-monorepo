import { useState } from "react";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import type { captureUserFeedback } from "../lib/sentry";
import { measureSurface } from "../test/input-rules";
import { render, screen, waitFor } from "../test/test-utils";
import { FeedbackModal } from "./FeedbackModal";

declare module "vitest/browser" {
    interface BrowserCommands {
        /** Answers the next file picker with this file (graphty/vitest.config.ts). */
        chooseNextFile: (name: string, mimeType: string, text: string) => Promise<void>;
    }
}

/** Where the modal sends the feedback, in place of Sentry. */
const mockCaptureUserFeedback = vi.fn<typeof captureUserFeedback>();

describe("FeedbackModal", () => {
    beforeEach(() => {
        mockCaptureUserFeedback.mockClear();
        // Mock successful feedback submission by default
        mockCaptureUserFeedback.mockReturnValue({
            success: true,
            message: "Thank you for your feedback!",
        });
    });

    it("renders modal when opened", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Send Feedback" })).toBeInTheDocument();
    });

    it("does not render modal when closed", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened={false} onClose={vi.fn()} />);
        expect(screen.queryByText("Send Feedback")).not.toBeInTheDocument();
    });

    it("disables submit when message is empty", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        expect(screen.getByRole("button", { name: /Send Feedback/i })).toBeDisabled();
    });

    it("enables submit when message is provided", async () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        const textarea = page.getByPlaceholder(/Describe the issue/);
        await userEvent.fill(textarea, "Bug report");
        expect(screen.getByRole("button", { name: /Send Feedback/i })).not.toBeDisabled();
    });

    it("calls onClose when Cancel is clicked", async () => {
        const onClose = vi.fn();
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={onClose} />);
        await userEvent.click(page.getByRole("button", { name: /Cancel/i }));
        expect(onClose).toHaveBeenCalled();
    });

    it("renders name and email fields", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        expect(screen.getByPlaceholderText("Your name")).toBeInTheDocument();
        expect(screen.getByPlaceholderText("your.email@example.com")).toBeInTheDocument();
    });

    it("shows message field label with required indicator", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        // The label should indicate it's required with an asterisk
        expect(screen.getByText(/What happened\?/)).toBeInTheDocument();
    });

    it("attaches files through the file picker button and sends them", async () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        expect(screen.getByText("Attachments (optional)")).toBeInTheDocument();
        await commands.chooseNextFile("steps.txt", "text/plain", "1. open\n");
        await userEvent.click(page.getByRole("button", { name: "Choose file", exact: true }));
        await waitFor(() => {
            expect(screen.getByText("steps.txt")).toBeInTheDocument();
        });
        await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "With a file");
        await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));
        await waitFor(() => {
            expect(mockCaptureUserFeedback).toHaveBeenCalled();
        });
        const sent = mockCaptureUserFeedback.mock.calls[0][0];
        assert.deepEqual(
            sent.attachments?.map((file) => file.filename),
            ["steps.txt"],
        );
    });

    it("meets the input rules: Name and Email on one line, labels above, the file picker", () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} defaultName="Ada" />);
        const dialog = screen.getByRole("dialog");
        const measured = measureSurface(dialog, { ignore: ".mantine-Modal-close" });
        // Name and Email, What happened?, Choose file, Cancel and Send.
        assert.strictEqual(measured.rows, 4);
        assert.lengthOf(measured.labelsLeftOfInput, 0);
        assert.deepEqual(measured.rawMantine, []);
        assert.isNull(document.querySelector(".mantine-FileInput-root"));
        // The default name is shown; the label carries one required mark.
        expect(screen.getByRole("textbox", { name: "Name (optional)" })).toHaveValue("Ada");
        assert.strictEqual(screen.getByText(/What happened\?/).closest("label")?.textContent, "What happened? *");
    });

    it("updates name field when typed into", async () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        const nameInput = screen.getByPlaceholderText("Your name");
        await userEvent.fill(page.getByPlaceholder("Your name", { exact: true }), "John Doe");
        expect(nameInput).toHaveValue("John Doe");
    });

    it("updates email field when typed into", async () => {
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
        const emailInput = screen.getByPlaceholderText("your.email@example.com");
        await userEvent.fill(page.getByPlaceholder("your.email@example.com", { exact: true }), "john@example.com");
        expect(emailInput).toHaveValue("john@example.com");
    });

    it("submits feedback with message only", async () => {
        const onClose = vi.fn();
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={onClose} />);

        // Fill in message
        const textarea = page.getByPlaceholder(/Describe the issue/);
        await userEvent.fill(textarea, "Test feedback message");

        // Click submit
        await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));

        await waitFor(() => {
            expect(mockCaptureUserFeedback).toHaveBeenCalledWith({
                name: undefined,
                email: undefined,
                message: "Test feedback message",
                attachments: undefined,
            });
        });

        await waitFor(() => {
            expect(onClose).toHaveBeenCalled();
        });
    });

    it("submits feedback with name and email", async () => {
        const onClose = vi.fn();
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={onClose} />);

        // Fill in name
        await userEvent.fill(page.getByPlaceholder("Your name", { exact: true }), "John Doe");

        // Fill in email
        await userEvent.fill(page.getByPlaceholder("your.email@example.com", { exact: true }), "john@example.com");

        // Fill in message
        await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "Test feedback");

        // Click submit
        await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));

        await waitFor(() => {
            expect(mockCaptureUserFeedback).toHaveBeenCalledWith({
                name: "John Doe",
                email: "john@example.com",
                message: "Test feedback",
                attachments: undefined,
            });
        });
    });

    it("resets form after successful submission", async () => {
        const onClose = vi.fn();
        render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={onClose} />);

        // Fill in fields
        await userEvent.fill(page.getByPlaceholder("Your name", { exact: true }), "John");
        await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "Test");

        // Click submit
        await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));

        await waitFor(() => {
            expect(onClose).toHaveBeenCalled();
        });

        // The form values are reset internally, but since the modal closes,
        // we can verify onClose was called which triggers the reset
        expect(mockCaptureUserFeedback).toHaveBeenCalled();
    });

    it("shows no alert when reopened after a successful send", async () => {
        /** Keeps the modal mounted while it opens and closes, as the workspace does. */
        function Harness(): React.JSX.Element {
            const [opened, setOpened] = useState(true);
            return (
                <>
                    <button
                        type="button"
                        onClick={() => {
                            setOpened(true);
                        }}
                    >
                        Open feedback
                    </button>
                    <FeedbackModal
                        send={mockCaptureUserFeedback}
                        opened={opened}
                        onClose={() => {
                            setOpened(false);
                        }}
                    />
                </>
            );
        }
        render(<Harness />);

        await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "First report");
        await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));
        await waitFor(() => {
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        });

        await userEvent.click(page.getByRole("button", { name: "Open feedback", exact: true }));
        await waitFor(() => {
            expect(screen.getByRole("dialog")).toBeInTheDocument();
        });
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.getByPlaceholderText(/Describe the issue/)).toHaveValue("");
    });

    describe("error handling", () => {
        it("shows error alert when Sentry is not configured", async () => {
            mockCaptureUserFeedback.mockReturnValue({
                success: false,
                message: "Feedback could not be sent. Error reporting is not configured.",
            });

            const onClose = vi.fn();
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={onClose} />);

            // Fill in message
            await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "Test feedback");

            // Click submit
            await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));

            // Should show error alert
            await waitFor(() => {
                expect(screen.getByRole("alert")).toBeInTheDocument();
                expect(screen.getByText(/Error reporting is not configured/)).toBeInTheDocument();
            });

            // Modal should NOT close on error
            expect(onClose).not.toHaveBeenCalled();
        });

        it("keeps form data when submission fails", async () => {
            mockCaptureUserFeedback.mockReturnValue({
                success: false,
                message: "Feedback could not be sent.",
            });

            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);

            // Fill in all fields
            await userEvent.fill(page.getByPlaceholder("Your name", { exact: true }), "John Doe");
            await userEvent.fill(page.getByPlaceholder("your.email@example.com", { exact: true }), "john@example.com");
            await userEvent.fill(page.getByPlaceholder(/Describe the issue/), "My feedback message");

            // Click submit
            await userEvent.click(page.getByRole("button", { name: /Send Feedback/i }));

            // Wait for error alert
            await waitFor(() => {
                expect(screen.getByRole("alert")).toBeInTheDocument();
            });

            // Form data should be preserved
            expect(screen.getByPlaceholderText("Your name")).toHaveValue("John Doe");
            expect(screen.getByPlaceholderText("your.email@example.com")).toHaveValue("john@example.com");
            expect(screen.getByPlaceholderText(/Describe the issue/)).toHaveValue("My feedback message");
        });
    });

    describe("password autocomplete prevention", () => {
        // Regression test: browsers ignore autoComplete="off" but respect semantic values
        // and password manager-specific data attributes

        it("has password manager ignore attributes on form element", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const form = document.querySelector("form");
            expect(form).toHaveAttribute("data-lpignore", "true");
            expect(form).toHaveAttribute("data-form-type", "other");
            expect(form).toHaveAttribute("data-1p-ignore");
            expect(form).toHaveAttribute("autocomplete", "off");
            // Form ID contains "search" to prevent LastPass from treating it as a login form
            expect(form).toHaveAttribute("id", "feedback-search-form");
        });

        it("has field names with 'search' keyword to avoid LastPass heuristics", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const nameInput = screen.getByPlaceholderText("Your name");
            const emailInput = screen.getByPlaceholderText("your.email@example.com");
            // Names containing "search" prevent LastPass from matching to saved credentials
            expect(nameInput.getAttribute("name")).toContain("search");
            expect(emailInput.getAttribute("name")).toContain("search");
        });

        it("has password manager ignore attributes on name field", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const nameInput = screen.getByPlaceholderText("Your name");
            expect(nameInput).toHaveAttribute("data-1p-ignore");
            expect(nameInput).toHaveAttribute("data-lpignore", "true");
        });

        it("has password manager ignore attributes on email field", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const emailInput = screen.getByPlaceholderText("your.email@example.com");
            expect(emailInput).toHaveAttribute("data-1p-ignore");
            expect(emailInput).toHaveAttribute("data-lpignore", "true");
        });

        it("uses autocomplete='off' on input fields", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const nameInput = screen.getByPlaceholderText("Your name");
            const emailInput = screen.getByPlaceholderText("your.email@example.com");

            // Combined with data-lpignore and "search" in field names,
            // autocomplete="off" helps prevent password manager autofill
            expect(nameInput).toHaveAttribute("autocomplete", "off");
            expect(emailInput).toHaveAttribute("autocomplete", "off");
        });

        it("does not have password-related autocomplete attributes", () => {
            render(<FeedbackModal send={mockCaptureUserFeedback} opened onClose={vi.fn()} />);
            const allInputs = screen.getAllByRole("textbox");

            const passwordAutocompleteValues = ["current-password", "new-password", "password", "username"];

            allInputs.forEach((input) => {
                const autocomplete = input.getAttribute("autocomplete");
                passwordAutocompleteValues.forEach((value) => {
                    expect(autocomplete).not.toBe(value);
                });
            });
        });
    });
});
