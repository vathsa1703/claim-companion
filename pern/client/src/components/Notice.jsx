import Icon from './Icon.jsx';

const ICON = { info: 'info', warning: 'alert', error: 'alert', good: 'tick' };

/** A message box. Errors are announced at once. */
export default function Notice({ tone = 'info', children, action, onAction }) {
  return (
    <div className={'notice ' + tone} role={tone === 'error' ? 'alert' : undefined}>
      <Icon name={ICON[tone]} size={20} />
      <div>
        <p>{children}</p>
        {action && <button type="button" className="link" onClick={onAction}>{action}</button>}
      </div>
    </div>
  );
}

export const ErrorNotice = ({ error, onRetry, action = 'Try again' }) => (
  <Notice tone="error" action={onRetry && action} onAction={onRetry}>{error.message}</Notice>
);
