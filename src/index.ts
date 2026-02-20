import {
  BoxRenderable,
  createCliRenderer,
  InputRenderable,
  Text,
  TextRenderable,
  type KeyEvent,
  ScrollBoxRenderable,
} from "@opentui/core";
import { createOpencode } from "../node_modules/@opencode-ai/sdk/dist/src/index.js";

const { client, server } = await createOpencode({
  port: 4099,
});

const renderer = await createCliRenderer({ exitOnCtrlC: true });

const app = new BoxRenderable(renderer.root.ctx, {
  flexGrow: 1,
});
renderer.root.add(app);

const viewport = new ScrollBoxRenderable(renderer.root.ctx, {
  flexGrow: 1,
  border: true,
  padding: 0,
  scrollX: true,
  scrollY: false,
  horizontalScrollbarOptions: {
    visible: false,
  },
  contentOptions: {
    flexDirection: "row",
    alignItems: "stretch",
    padding: 0,
    gap: 1,
  },
});

const quitPrompt = new BoxRenderable(renderer.root.ctx, {
  position: "absolute",
  left: 2,
  right: 2,
  bottom: 1,
  height: 3,
  border: true,
  justifyContent: "center",
  alignItems: "center",
  visible: false,
  zIndex: 100,
});
quitPrompt.add(
  Text({
    content: "Quit niri-tui? [y/N]",
  }),
);

let focusedIndex = -1;
let confirmingQuit = false;
let nextWindowNumber = 1;
let shuttingDown = false;

type TileWindow = {
  box: BoxRenderable;
  status: TextRenderable;
  input: InputRenderable;
  number: number;
  sessionID: string | null;
  busy: boolean;
};

const windowsState: TileWindow[] = [];
const UNFOCUSED_BORDER_COLOR = "#5f5f5f";
const FOCUSED_BORDER_COLOR = "#44c2ff";

function updateWindowBorders() {
  windowsState.forEach((windowState, index) => {
    const isFocused = index === focusedIndex;
    windowState.box.borderColor = isFocused
      ? FOCUSED_BORDER_COLOR
      : UNFOCUSED_BORDER_COLOR;
  });
}

function randomWindowWidth() {
  const minWidth = 18;
  const maxWidth = 44;
  return Math.floor(Math.random() * (maxWidth - minWidth + 1)) + minWidth;
}

function getWindowBounds(windowBox: BoxRenderable) {
  const layout = windowBox.getLayoutNode().getComputedLayout();
  const left = Number.isFinite(layout.left) ? layout.left : windowBox.x;
  const width = Number.isFinite(layout.width) ? layout.width : windowBox.width;
  return { left, right: left + width };
}

function keepFocusedInView() {
  if (focusedIndex < 0 || focusedIndex >= windowsState.length) {
    return;
  }

  const focused = windowsState[focusedIndex];
  if (!focused) {
    return;
  }

  const { left, right } = getWindowBounds(focused.box);
  const windowWidth = Math.max(1, right - left);
  const viewportWidth = Math.max(1, viewport.viewport.width);
  const currentLeft = viewport.scrollLeft;
  const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewportWidth);

  let nextScrollLeft = currentLeft;

  if (windowWidth <= viewportWidth) {
    const minVisibleScroll = right - viewportWidth;
    const maxVisibleScroll = left;
    nextScrollLeft = Math.max(
      minVisibleScroll,
      Math.min(currentLeft, maxVisibleScroll),
    );
  } else {
    nextScrollLeft = left;
  }

  const clampedScrollLeft = Math.max(
    0,
    Math.min(maxScrollLeft, nextScrollLeft),
  );
  if (clampedScrollLeft !== currentLeft) {
    viewport.scrollLeft = clampedScrollLeft;
  }
}

function focusWindow(nextIndex: number) {
  if (windowsState.length === 0) {
    focusedIndex = -1;
    return;
  }

  const maxIndex = windowsState.length - 1;
  focusedIndex = Math.max(0, Math.min(nextIndex, maxIndex));
  const focused = windowsState[focusedIndex];
  if (!focused) {
    return;
  }
  updateWindowBorders();
  focused.box.focus();
  focused.input.focus();
  keepFocusedInView();
  process.nextTick(() => {
    keepFocusedInView();
  });
}

async function createSessionForWindow(windowState: TileWindow) {
  try {
    windowState.status.content = "creating session...";
    const result = await client.session.create({ throwOnError: true });
    const sessionID = result.data.id;
    windowState.sessionID = sessionID;
    windowState.box.title = `Window ${windowState.number} • ${sessionID.slice(0, 8)}`;
    windowState.status.content = `session: ${sessionID}`;
  } catch {
    windowState.status.content = "failed to create session";
  }
}

async function submitWindowInput(windowState: TileWindow) {
  const prompt = windowState.input.value.trim();
  if (!prompt || !windowState.sessionID || windowState.busy) {
    return;
  }

  windowState.busy = true;
  windowState.input.value = "";
  windowState.status.content = "sending...";

  try {
    await client.session.prompt({
      throwOnError: true,
      path: { id: windowState.sessionID },
      body: {
        parts: [{ type: "text", text: prompt }],
      },
    });
    windowState.status.content = `sent: ${prompt.slice(0, 48)}`;
  } catch {
    windowState.status.content = "failed to send prompt";
  } finally {
    windowState.busy = false;
  }
}

function addWindow() {
  const windowNumber = nextWindowNumber++;
  const insertionIndex =
    focusedIndex >= 0 ? focusedIndex + 1 : windowsState.length;

  const windowBox = new BoxRenderable(renderer.root.ctx, {
    width: randomWindowWidth(),
    height: "100%",
    border: true,
    borderColor: UNFOCUSED_BORDER_COLOR,
    focusedBorderColor: FOCUSED_BORDER_COLOR,
    title: `Window ${windowNumber}`,
    focusable: true,
    flexDirection: "column",
    rowGap: 1,
    padding: 1,
    justifyContent: "center",
    alignItems: "stretch",
    onMouseDown: () => {
      const clickedIndex = windowsState.findIndex(
        (windowState) => windowState.box === windowBox,
      );
      if (clickedIndex >= 0) {
        focusWindow(clickedIndex);
      }
    },
  });

  const statusText = new TextRenderable(renderer.root.ctx, {
    content: "creating session...",
  });

  const inputContainer = new BoxRenderable(renderer.root.ctx, {
    border: true,
    height: 3,
    paddingX: 1,
    justifyContent: "center",
  });

  const input = new InputRenderable(renderer.root.ctx, {
    width: "100%",
    placeholder: "Type a prompt and press Enter",
    onSubmit: () => {
      const windowState = windowsState.find((item) => item.input === input);
      if (windowState) {
        void submitWindowInput(windowState);
      }
    },
  });

  inputContainer.add(input);

  windowBox.add(
    Text({
      content: `tile ${windowNumber}`,
    }),
  );
  windowBox.add(statusText);
  windowBox.add(inputContainer);

  const windowState: TileWindow = {
    box: windowBox,
    status: statusText,
    input,
    number: windowNumber,
    sessionID: null,
    busy: false,
  };

  viewport.add(windowBox, insertionIndex);
  windowsState.splice(insertionIndex, 0, windowState);

  focusWindow(insertionIndex);
  void createSessionForWindow(windowState);
}

function closeFocusedWindow() {
  if (focusedIndex < 0 || focusedIndex >= windowsState.length) {
    return;
  }

  const closingIndex = focusedIndex;
  const windowState = windowsState[closingIndex];
  if (!windowState) {
    return;
  }

  viewport.remove(windowState.box.id);
  windowsState.splice(closingIndex, 1);

  if (windowsState.length === 0) {
    focusedIndex = -1;
    return;
  }

  focusWindow(Math.min(closingIndex, windowsState.length - 1));
}

function setQuitPromptVisible(visible: boolean) {
  confirmingQuit = visible;
  quitPrompt.visible = visible;
  if (visible) {
    quitPrompt.focus();
  } else {
    focusWindow(focusedIndex);
  }
}

function quitApp() {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  renderer.keyInput.off("keypress", onKeyPress);
  server.close();
  renderer.destroy();
  process.exit(0);
}

function onKeyPress(key: KeyEvent) {
  const keyName = key.name.toLowerCase();
  const isAltCombo = (key.option || key.meta) && !key.ctrl;

  if (confirmingQuit) {
    if (keyName === "y" || keyName === "return") {
      key.preventDefault();
      quitApp();
      return;
    }

    if (keyName === "n" || keyName === "escape") {
      setQuitPromptVisible(false);
      key.preventDefault();
      return;
    }

    key.preventDefault();
    return;
  }

  if (keyName === "q") {
    setQuitPromptVisible(true);
    key.preventDefault();
    return;
  }

  if (isAltCombo && keyName === "h") {
    focusWindow(focusedIndex - 1);
    key.preventDefault();
    return;
  }

  if (isAltCombo && keyName === "l") {
    focusWindow(focusedIndex + 1);
    key.preventDefault();
    return;
  }

  if (isAltCombo && keyName === "x") {
    closeFocusedWindow();
    key.preventDefault();
    return;
  }

  if (keyName === "a" || keyName === "+") {
    addWindow();
    key.preventDefault();
    return;
  }
}

app.add(viewport);
app.add(quitPrompt);

viewport.onSizeChange = () => {
  keepFocusedInView();
};

renderer.keyInput.on("keypress", onKeyPress);

addWindow();
