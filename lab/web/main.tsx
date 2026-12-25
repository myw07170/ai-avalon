import { createRoot } from "react-dom/client";
import "./style.css";

const roadmap = [
  ["3B", "Preset manager", "Save and compare experiment configurations."],
  ["3C", "Headless runner", "Run batches of games with controlled seat assignments."],
  ["3D", "Telemetry & storage", "Keep local records of decisions, model calls and costs."],
  ["4A", "Evaluation engine", "Compare agent performance and decision quality."],
];

function TableDiagram() {
  return (
    <svg className="table" viewBox="0 0 300 300" role="img" aria-label="Five AI seats around the Avalon table">
      <circle cx="150" cy="150" r="133" fill="none" stroke="currentColor" strokeDasharray="1 5" />
      <circle cx="150" cy="150" r="105" fill="white" stroke="currentColor" />
      <circle cx="150" cy="150" r="78" fill="none" stroke="currentColor" opacity=".25" />
      {[0, 1, 2, 3, 4].map(i => (
        <g key={i} transform={`rotate(${i * 72} 150 150)`}>
          <path d="M150 45 212 235 50 118Z" fill="none" stroke="currentColor" opacity=".12" />
          <circle cx="150" cy="45" r="21" fill="currentColor" />
          <text x="150" y="45" textAnchor="middle" dy=".35em" fill="white"
            transform={`rotate(${-i * 72} 150 45)`}>{i + 1}</text>
        </g>
      ))}
      <path fill="currentColor" d="m150 126 17 29-17 19-17-19zm0 10-10 18 10 11 10-11z" fillRule="evenodd" />
    </svg>
  );
}

function App() {
  return (
    <main>
      <header>
        <span>Development Environment</span>
        <span className="mode">Mock</span>
      </header>
      <section className="intro">
        <div>
          <span className="phase">Phase 3.0 · Environment &amp; isolation</span>
          <h1>AI Avalon <em>Lab</em></h1>
          <p>Test the shared game engine and agent harness locally with five AI players. No account, API key or paid model calls required.</p>
          <h2>Run a smoke test from the repository root</h2>
          <code>pnpm lab:smoke</code>
        </div>
        <TableDiagram />
      </section>
      <section className="roadmap">
        <h2>Planned modules</h2>
        <ul>
          {roadmap.map(([phase, name, description]) => (
            <li key={phase}>
              <span className="phase">Phase {phase}</span>
              <h3>{name}</h3>
              <p>{description}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
