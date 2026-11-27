import type { Metadata } from 'next';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './studio.css';

export const metadata: Metadata = {
  title: 'NAVITARA Studio',
  description: 'A workspace for creating, reviewing, and rendering videos.',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
