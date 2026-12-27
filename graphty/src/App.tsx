import { ErrorBoundary } from "./components/ErrorBoundary";
import { Workspace } from "./workspace/Workspace";

/**
 * Main application component.
 *
 * The workspace is the app. Any other query string, including `?next` (the parameter
 * it was built behind) and `?legacy` (the removed old shell), opens it too, so old
 * links keep working. `?demo` (the removed legacy component gallery) opens it too: the one
 * component catalog is compact-mantine's Storybook.
 * @returns The application root component.
 */
export function App(): React.JSX.Element {
    return (
        <ErrorBoundary>
            <Workspace initialState={{ autosave: true }} />
        </ErrorBoundary>
    );
}
