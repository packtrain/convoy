import { TaskItem } from "@tiptap/extension-list";
import type { Node } from "@tiptap/pm/model";

export const ArtifactTaskItem = TaskItem.configure({ nested: true }).extend({
  addNodeView() {
    return ({ editor, node, getPos }) => {
      const dom = document.createElement("li");
      const control = document.createElement("label");
      control.contentEditable = "false";
      const checkbox = document.createElement("button");
      checkbox.type = "button";
      checkbox.setAttribute("role", "checkbox");
      control.append(checkbox);
      const contentDOM = document.createElement("div");
      dom.append(control, contentDOM);

      function update(item: Node) {
        if (item.type !== node.type) return false;
        dom.dataset.checked = String(item.attrs.checked);
        checkbox.setAttribute("aria-checked", dom.dataset.checked);
        checkbox.setAttribute("aria-label", `Task item: ${item.firstChild?.textContent || "empty task item"}`);
        return true;
      }

      update(node);
      control.addEventListener("mousedown", (event) => event.preventDefault());
      checkbox.addEventListener("click", () => {
        if (!editor.isEditable) return;
        const position = getPos();
        if (position === undefined) return;
        const { state, view } = editor;
        const item = state.doc.nodeAt(position);
        if (item?.type !== node.type) return;
        view.dispatch(state.tr.setNodeMarkup(position, undefined, { ...item.attrs, checked: !item.attrs.checked }));
      });

      return { dom, contentDOM, update, stopEvent: (event) => control.contains(event.target as globalThis.Node) };
    };
  },
});
