export interface SketchPopupContentOptions {
  name: string;
  /** For example, "You last updated this sketch on 12/29/2026" */
  byline: string;
  /** Forum topic the sketch was shared in */
  topic?: { prefix: string; title: string; onClick: () => void };
  viewReports: { label: string; onClick: () => void };
  /** Omit for sketches shared in the forum, which can't be edited */
  edit?: { label: string; onClick: () => void };
  hide: { label: string; onClick: () => void };
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function button(
  className: string,
  { label, onClick }: { label: string; onClick: () => void }
) {
  const el = element("button", className, label);
  el.type = "button";
  el.addEventListener("click", onClick);
  return el;
}

/**
 * Content of the map popup for a sketch. Sketch names, author names, and topic
 * titles are written by other users, so they are only ever set as text.
 */
export default function sketchPopupContent({
  name,
  byline,
  topic,
  viewReports,
  edit,
  hide,
}: SketchPopupContentOptions): HTMLElement {
  const container = element("div", "sketch-popup");

  const title = element("h2", "sketch-popup-title", name);
  title.title = name;
  container.appendChild(title);
  container.appendChild(element("p", "sketch-popup-byline", byline));

  if (topic) {
    const line = element("p", "sketch-popup-byline", `${topic.prefix} `);
    line.appendChild(
      button("sketch-popup-topic", {
        label: topic.title,
        onClick: topic.onClick,
      })
    );
    container.appendChild(line);
  }

  const actions = element("div", "sketch-popup-actions");
  actions.appendChild(button("sketch-popup-button", viewReports));
  if (edit) {
    actions.appendChild(button("sketch-popup-button", edit));
  }
  actions.appendChild(button("sketch-popup-hide", hide));
  container.appendChild(actions);

  return container;
}
