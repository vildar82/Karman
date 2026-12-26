import { useLayoutEffect, useRef } from 'react';
import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const markdown = new Marked({
  renderer: {
    html: ({ text }) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
    image: ({ text }) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
  },
});

export function Markdown({ source }: { source: string }) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = container.current!;
    try {
      const fragment = DOMPurify.sanitize(markdown.parse(source, { async: false }), {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'a',
          'ul', 'ol', 'li', 'input', 'pre', 'code', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
        ALLOWED_ATTR: ['href', 'type', 'checked', 'disabled', 'start'],
        ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:)/i,
      });
      for (const link of fragment.querySelectorAll('a[href]')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
      }
      for (const input of fragment.querySelectorAll('input')) {
        input.type = 'checkbox';
        input.disabled = true;
      }
      node.replaceChildren(fragment);
    } catch {
      node.textContent = source;
    }
  }, [source]);
  return <div className="task-markdown" ref={container} />;
}