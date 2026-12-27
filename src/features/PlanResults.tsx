import { useId } from "react";
import { CircleAlert, Wallet } from "lucide-react";
import type { PlanInput, PlanResult } from "./riskPlan";
import s from "./planResults.module.css";

type Props = { input: PlanInput; result: PlanResult; symbol: string };

const cents = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const precise = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
const fractional = new Intl.NumberFormat("en-US", { maximumFractionDigits: 12 });
const small = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });

// Keep tiny fees, prices and fractional quantities distinct from zero.
function amount(value: number) {
  if (value >= 1e9 || (value > 0 && value < 1e-6)) return value.toExponential(3);
  return value > 0 && value < 0.1 ? small.format(value) : cents.format(value);
}

function units(value: number) {
  if (value >= 1e12 || (value > 0 && value < 1e-8)) return value.toExponential(6);
  return value < 1e-5 ? fractional.format(value) : precise.format(value);
}

export default function PlanResults({ input, result, symbol }: Props) {
  const title = useId();
  return (
    <section className={"panel " + s.report} aria-labelledby={title}>
      <div className={s.heading}>
        <h2 id={title}>P&amp;L after fees</h2>
        {result.ok && (
          <span>
            {input.side} · {input.leverage}×
          </span>
        )}
      </div>
      <div role="status">
        {!result.ok ? (
          <p className={s.error}>
            <CircleAlert size={17} aria-hidden />
            {result.error}
          </p>
        ) : (
          <>
            <dl className={s.outcomes} data-wide={Math.max(result.loss, result.reward) >= 1e6}>
              <div>
                <dt>At stop · USDT</dt>
                <dd className="negative">−{amount(result.loss)}</dd>
                <dd>{amount(result.entryFee + result.stopFee)} in fees</dd>
              </div>
              <div>
                <dt>At target · USDT</dt>
                <dd className="positive">+{amount(result.reward)}</dd>
                <dd>{amount(result.entryFee + result.targetFee)} in fees</dd>
              </div>
            </dl>
            <div className={s.scale} aria-hidden="true">
              <span style={{ flexGrow: 1 / (1 + result.ratio) }} />
              <span style={{ flexGrow: result.ratio / (1 + result.ratio) }} />
            </div>
            <div className={s.ratio}>
              Net risk / reward <strong>1 : {amount(result.ratio)}</strong>
            </div>
            {result.limited && (
              <p className={s.notice}>
                <Wallet size={16} aria-hidden />
                Available balance limits the position size.
              </p>
            )}
          </>
        )}
      </div>
      {result.ok && (
        <dl className={s.position}>
          <div>
            <dt>Quantity · {symbol}</dt>
            <dd>{units(result.quantity)}</dd>
          </div>
          <div>
            <dt>Risk budget · USDT</dt>
            <dd>{amount(result.budget)}</dd>
          </div>
          <div>
            <dt>Margin · USDT</dt>
            <dd>{amount(result.margin)}</dd>
          </div>
          <div>
            <dt>Notional · USDT</dt>
            <dd>{amount(result.notional)}</dd>
          </div>
          <div>
            <dt>Break-even · USDT</dt>
            <dd>{units(result.breakEven)}</dd>
          </div>
          <div>
            <dt>Liquidation · USDT</dt>
            <dd>{units(result.liquidation)}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
