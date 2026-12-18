import Icon from './Icon.jsx';

const STEPS = ['Payment', 'Patient and policy', 'Documents', 'Checklist', 'Claim packet'];

export default function Header({ step, onBack, onSettings }) {
  return (
    <header>
      <div className="bar">
        {onBack
          ? <button className="icon-button" onClick={onBack} aria-label="Back"><Icon name="back" /></button>
          : <span className="icon-button" />}
        <span className="brand">Claim Companion</span>
        <button className="icon-button" onClick={onSettings} aria-label="Settings"><Icon name="settings" /></button>
      </div>
      <div className="progress">
        <div className="segments" aria-hidden="true">
          {STEPS.map((name, i) => <i key={name} className={i < step ? 'on' : ''} />)}
        </div>
        <p><b>Step {step} of {STEPS.length}</b> {STEPS[step - 1]}</p>
      </div>
    </header>
  );
}
