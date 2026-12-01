import { render } from '@testing-library/react';
import { Markdown, renderMarkdown } from './Markdown';

describe('Markdown', () => {
  it('strips scripts, event handlers and javascript: links', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script><img src=x onerror=alert(1)> [x](javascript:alert(1)) <iframe src="//evil"></iframe>',
    );
    expect(html).not.toMatch(/<script|onerror|href="javascript:|<iframe/i);
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toMatch(/href="javascript:/i);
  });
  it('renders GFM and makes links safe', () => {
    const html = renderMarkdown('**bold** [docs](https://example.com)');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });
  it('shows a placeholder for empty content', () => {
    const { getByText } = render(<Markdown source="  " />);
    expect(getByText('No description provided.')).toBeInTheDocument();
  });
});
