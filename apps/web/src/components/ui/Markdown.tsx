import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { clsx } from 'clsx';
import { useMemo } from 'react';

/**
 * Renders untrusted Markdown (issue bodies, wiki pages, release notes):
 * marked → DOMPurify with a strict allow-list. Links open safely; no raw HTML
 * scripts, styles, iframes or event handlers survive.
 */
const ALLOWED_TAGS = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'em',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'input',
  'img',
];

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('rel', 'noopener noreferrer nofollow');
    node.setAttribute('target', '_blank');
  }
  if (node.tagName === 'INPUT') {
    node.setAttribute('disabled', '');
  }
});

export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true, breaks: true }) as string;
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ['href', 'title', 'alt', 'src', 'type', 'checked', 'disabled'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|\/)/i,
  });
}

export function Markdown({ source, className }: { source: string | null | undefined; className?: string }) {
  const html = useMemo(() => renderMarkdown(source ?? ''), [source]);
  if (!source?.trim())
    return <p className={clsx('italic text-muted', className)}>No description provided.</p>;
  return <div className={clsx('markdown-body', className)} dangerouslySetInnerHTML={{ __html: html }} />;
}
