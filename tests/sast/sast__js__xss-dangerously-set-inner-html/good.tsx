import DOMPurify from 'dompurify';

const ICON = '<svg viewBox="0 0 10 10"><circle r="5"/></svg>';

export function Comment({ comment }: { comment: { html: string } }) {
  const clean = DOMPurify.sanitize(comment.html);
  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(comment.html) }} />
      <div dangerouslySetInnerHTML={{ __html: clean }} />
      <span dangerouslySetInnerHTML={{ __html: ICON }} />
      <span dangerouslySetInnerHTML={{ __html: '<br/>' }} />
      <p>{comment.html}</p>
    </>
  );
}
