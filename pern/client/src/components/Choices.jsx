/** A group of radio buttons shown as a list of rows. `options` is [{ id, label, note }]. */
export default function Choices({ legend, name, options, value, onChange }) {
  return (
    <fieldset className="card choices">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.id}>
          <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} />
          <span className="grow"><span className="strong">{o.label}</span>{o.note && <span className="small">{o.note}</span>}</span>
        </label>
      ))}
    </fieldset>
  );
}
