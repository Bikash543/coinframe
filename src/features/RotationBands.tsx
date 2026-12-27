import { useId } from "react";
import { Circle, CircleCheck } from "lucide-react";
import { spreadText, type RotationGroup } from "./rotation";
import s from "./rotationBands.module.css";

type Props = {
  groups: RotationGroup[];
  active: RotationGroup["id"];
  choose: (id: RotationGroup["id"]) => void;
};

export default function RotationBands({ groups, active, choose }: Props) {
  const prefix = useId();

  return (
    <section className={"panel " + s.panel} aria-labelledby={prefix}>
      <div className={s.heading}>
        <h2 id={prefix}>24h turnover ranks</h2>
        <span className={s.hint}>Choose a row to filter the table</span>
        <span className={s.mobile}>Median vs BTC</span>
      </div>
      <div className={s.columns} aria-hidden="true">
        <span>Group</span>
        <span>Peers</span>
        <span className={s.scale}>Peer split vs BTC</span>
        <span className={s.counts}>
          <span className="positive">Ahead</span>
          <span>Tied</span>
          <span className="negative">Behind</span>
        </span>
        <span>Median vs BTC</span>
      </div>
      <div role="group" aria-label="Filter the table by 24h turnover rank, excluding BTC">
        {groups.map(({ id, label, rows, ahead, tied, behind, spread }) => {
          const selected = id === active;
          const Indicator = selected ? CircleCheck : Circle;
          const median = spreadText(spread);
          const unit = rows.length === 1 ? "peer" : "peers";
          return (
            <button
              type="button"
              key={id}
              className={s.row}
              onClick={() => choose(id)}
              aria-pressed={selected}
              aria-label={label}
              aria-describedby={prefix + id}
            >
              <span className={s.label}>
                <Indicator size={15} aria-hidden="true" />
                {label}
              </span>
              <span className={s.total}>
                {rows.length}
                <span className={s.mobile}> {unit}</span>
              </span>
              <span className={s.bar} aria-hidden="true">
                {rows.length > 0 && (
                  <>
                    <span style={{ flexGrow: ahead }} />
                    <span style={{ flexGrow: tied }} />
                    <span style={{ flexGrow: behind }} />
                  </>
                )}
              </span>
              <span className={s.counts}>
                <span className="positive">
                  {ahead}
                  <span className={s.mobile}> ahead</span>
                </span>
                <span>
                  {tied}
                  <span className={s.mobile}> tied</span>
                </span>
                <span className="negative">
                  {behind}
                  <span className={s.mobile}> behind</span>
                </span>
              </span>
              <strong className={spread ? (spread > 0 ? "positive" : "negative") : undefined}>
                {median}
              </strong>
              <span hidden id={prefix + id}>
                {rows.length === 0
                  ? "No eligible peers."
                  : `${rows.length} ${unit}. ${ahead} ahead, ${tied} tied, ${behind} behind. ` +
                    `Median spread vs BTC ${median.replace(" pp", " percentage points")}.`}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
