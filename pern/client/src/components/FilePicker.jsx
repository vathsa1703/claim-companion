import { useRef } from 'react';
import Icon from './Icon.jsx';
import { count } from '../format.js';

/** A file button plus the list of chosen files, each removable. The files themselves live in App, so Back keeps them. */
export default function FilePicker({ label, hint, accept, multiple = false, files, onChange }) {
  const input = useRef(null);

  function add(event) {
    const picked = [...event.target.files];
    event.target.value = '';   // so the same file can be picked again after removing it
    if (!picked.length) return;
    const isNew = (f) => !files.some((g) => g.name === f.name && g.size === f.size && g.lastModified === f.lastModified);
    onChange(multiple ? [...files, ...picked.filter(isNew)] : picked.slice(0, 1));
  }

  function remove(file) {
    onChange(files.filter((f) => f !== file));
    input.current.focus();
  }

  return (
    <div className="card picker">
      <label className="pick">
        <input ref={input} type="file" aria-label={label} accept={accept} multiple={multiple} onChange={add} />
        <Icon name="upload" />
        <span className="grow"><span className="strong">{label}</span><span className="small">{hint}</span></span>
      </label>
      {files.length > 0 && (
        <ul className="plain" aria-label={count(files.length, 'file') + ' chosen'}>
          {files.map((file, i) => (
            <li key={file.name + i} className="split file">
              <Icon name={/\.pdf$/i.test(file.name) ? 'file' : 'photo'} />
              <span className="grow">{file.name}</span>
              <button className="icon-button" onClick={() => remove(file)} aria-label={'Remove ' + file.name}><Icon name="bin" size={20} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
