import type { MDXComponents } from 'mdx/types';
import { VersionNote } from './VersionNote';

function Callout({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card/30 p-4 text-sm not-prose">
      <p className="font-semibold text-foreground mb-2">{title}</p>
      <div className="text-muted-foreground [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-foreground [&_ul]:list-disc [&_ul]:list-inside [&_ul]:space-y-1 [&_code]:text-xs [&_code]:bg-muted/50 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded">
        {children}
      </div>
    </div>
  );
}

function CreatorContact({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="creator-contact not-prose" aria-labelledby="creator-contact-heading">
      <style>{`
        .creator-contact { margin-top: 32px; padding: 24px; border: 1px solid #2A3650; border-radius: 12px; background: #1E2736; color: #FFFFFF; font-size: 1rem; line-height: 1.6; overflow-wrap: anywhere; }
        .creator-contact h2 { font-size: 1.125em; line-height: 1.5; margin: 0 0 12px; color: #FFFFFF; font-weight: 700; }
        .creator-contact p { margin: 0; color: #FFFFFF; }
        .creator-contact .mail-phrase { display: inline-block; max-width: 100%; vertical-align: baseline; }
        .creator-contact a { color: #FF8F00; text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
        .creator-contact a:focus-visible { outline: 2px solid #FF8F00; outline-offset: 2px; border-radius: 2px; }
        @media (max-width: 480px) { .creator-contact { padding: 16px; margin-top: 24px; } }
      `}</style>
      <h2 id="creator-contact-heading">{title}</h2>
      {children}
    </section>
  );
}

export const mdxComponents: MDXComponents = {
  Callout,
  VersionNote,
  CreatorContact,
};
