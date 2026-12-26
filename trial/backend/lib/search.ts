interface SearchElement {
  type: string;
  isDeleted?: boolean;
  text?: string;
  originalText?: string;
}

export function matches(query: string, title: string, elements: readonly SearchElement[]) {
  const term = query.trim().toLowerCase();
  return !term || title.toLowerCase().includes(term) || elements.some(element =>
    !element.isDeleted && element.type === 'text' &&
    (element.originalText ?? element.text ?? '').toLowerCase().includes(term));
}