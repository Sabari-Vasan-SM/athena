import React from 'react';

export function Comment({ comment }: { comment: { html: string } }) {
  return <div dangerouslySetInnerHTML={{ __html: comment.html }} />; // ruleid: unsanitized prop
}

export function Search() {
  const q = new URLSearchParams(location.search).get('q');
  const markup = { __html: `<b>Results for ${q}</b>` };
  return <p dangerouslySetInnerHTML={markup} />; // ruleid: URL data via local
}

export function Raw(props: { body: string }) {
  return React.createElement('section', { dangerouslySetInnerHTML: { __html: props.body } }); // ruleid: createElement form
}
