import { Icon } from "@/components/ui/Icon";

const STEPS = ["Profile", "This browser", "Ready"];

/** Where a new user is in setting up Whispr: profile, then this browser's keys, then the welcome. */
export function SetupSteps({ current }) {
  return <ol className="setup-steps" aria-label={`Setup, step ${current} of ${STEPS.length}`}>
    {STEPS.map((label, index) => {
      const step = index + 1;
      const state = step < current ? "done" : step === current ? "current" : "next";
      return <li key={label} className={`is-${state}`} aria-current={state === "current" ? "step" : undefined}>
        <span className="setup-step-bar" aria-hidden="true" />
        <span className="setup-step-label">
          <span className="setup-step-mark" aria-hidden="true">{state === "done" ? <Icon name="check" /> : step}</span>
          {label}
        </span>
      </li>;
    })}
  </ol>;
}
