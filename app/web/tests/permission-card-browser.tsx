// Entry for the opt-in pixel test. Mount the same component with the application fonts and styles,
// without a Vite dev server, canvas initialization, network requests or a running agent.
import { createRoot } from 'react-dom/client';
import type { ComponentProps } from 'react';
import '@fontsource/noto-sans-tc/400.css';
import '../src/ui/tokens.css';
import '../src/home.css';
import '../src/comments/comments.css';
import '../src/comments/permissions.css';
import { PermissionPrompt } from '../src/comments/PermissionPrompt';

declare global {
  interface Window {
    showPermissionCard(props: ComponentProps<typeof PermissionPrompt>): void;
  }
}
const root = createRoot(document.getElementById('root')!);
window.showPermissionCard = (props) => root.render(<PermissionPrompt {...props} />);
