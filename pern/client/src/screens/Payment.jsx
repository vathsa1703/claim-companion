import Screen from '../components/Screen.jsx';
import Icon from '../components/Icon.jsx';
import Switch from '../components/Switch.jsx';
import Loading from '../components/Loading.jsx';
import Notice, { ErrorNotice } from '../components/Notice.jsx';
import { rupees } from '../format.js';

export default function Payment({ moveFocus, payments, optIn, onOptIn, onCheck, onOtherBill, deleted }) {
  const list = payments.data ?? payments.previous;   // keep the list on screen while the switch reloads it
  // The biggest payment leads, so this also works with the switch off, when payments are not sorted by type.
  const main = list?.reduce((a, b) => (b.amount > a.amount ? b : a));
  const invited = optIn && Boolean(main?.message);

  return (
    <Screen title="Recent payments" moveFocus={moveFocus}
      dock={invited && <button className="primary" onClick={onCheck}>Check my cover</button>}>
      {deleted && <Notice tone="good">Your claim results have been deleted from the server.</Notice>}
      {payments.error && <ErrorNotice error={payments.error} onRetry={payments.retry} />}
      {!list && !payments.error && <Loading title="Getting your recent payments" />}

      {list && (
        <>
          <section className="card hero-payment">
            <span className="paid"><Icon name="tick" size={30} /></span>
            <p className="amount">{rupees(main.amount)}</p>
            <p className="strong">Paid to {main.merchant}</p>
            <p className="small">{main.date}</p>
            {invited && (
              <button className="invite" onClick={onCheck}>
                <Icon name="shield" size={28} />
                <span className="grow">Your health policy may cover this. <b>Check now</b></span>
                <Icon name="next" />
              </button>
            )}
          </section>

          <section className="card" aria-label="Other payments">
            <ul className="plain rows">
              {list.filter((p) => p !== main).map((p) => (
                <li key={p.id} className="split">
                  <span className="initial" aria-hidden="true">{p.merchant[0]}</span>
                  <span className="grow">
                    <span className="strong">{p.merchant}</span>
                    <span className="small">{p.date}</span>
                    {optIn && p.message && <span className="small tag">May be covered too</span>}
                  </span>
                  <span className="strong">{rupees(p.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <div className="card">
        <Switch label="Spot health payments" checked={optIn} onChange={onOptIn}
          note="Looks only at the type of business you paid. Switch it off any time." />
      </div>
      <button className="card row-button" onClick={onOtherBill}>
        <Icon name="bill" />
        <span className="grow"><span className="strong">Paid by cash or card?</span><span className="small">Check a bill with a photo or PDF</span></span>
        <Icon name="next" />
      </button>
    </Screen>
  );
}
