export default function Switch({ label, note, checked, onChange }) {
  return (
    <label className="switch">
      <span className="grow"><span className="strong">{label}</span><span className="small">{note}</span></span>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}
