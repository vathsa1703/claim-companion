import Icon from './Icon.jsx';

/** A section that opens on tap. The browser's own <details> handles the keyboard and screen readers. */
export default function Fold({ title, note, className = 'card', children }) {
  return (
    <details className={'fold ' + className}>
      <summary>
        <span className="grow"><span className="strong">{title}</span>{note && <span className="small">{note}</span>}</span>
        <Icon name="down" />
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
