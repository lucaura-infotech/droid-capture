// Renders the state sent by the extension and reports clicks. All text goes through textContent.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (type, extra) => vscode.postMessage({ type, ...extra });

  let state;
  /** Local time at which the recording started, derived from the elapsed time in each update. */
  let recordingStartedAt = 0;
  const rendered = new Map();

  function el(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes || {})) {
      if (key === 'onclick') {
        node.addEventListener('click', value);
      } else if (value !== undefined && value !== false) {
        node.setAttribute(key, value === true ? '' : value);
      }
    }
    node.append(...children.filter((child) => child !== undefined && child !== false));
    return node;
  }
  const icon = (name, spin) => el('span', { class: `codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}`, 'aria-hidden': 'true' });
  const link = (label, type) => el('button', { class: 'link', 'data-key': type, onclick: () => send(type) }, label);

  /** Rebuilds a section only when its data changed, and puts keyboard focus back where it was. */
  function section(id, data, build) {
    const json = JSON.stringify(data);
    if (rendered.get(id) === json) {
      return;
    }
    rendered.set(id, json);
    const container = $(id);
    const key = container.contains(document.activeElement) ? document.activeElement.getAttribute('data-key') : null;
    container.replaceChildren(...[].concat(build()).filter(Boolean));
    if (key) {
      const target = [...container.querySelectorAll('[data-key]')].find((node) => node.getAttribute('data-key') === key);
      if (target) {
        target.focus();
      }
    }
  }

  const HINTS = {
    unauthorized: 'Unlock the phone and accept “Allow USB debugging?”.',
    offline: 'Reconnect the cable, or turn Wireless debugging off and on.',
    noPermissions: 'On Linux, install the Android udev rules, then reconnect the phone.',
    unavailable: 'Start Android normally to capture the screen.',
  };

  function renderDevices() {
    const { adb, devices, loadingDevices, selectedId } = state;
    if (loadingDevices) {
      return el('p', { class: 'empty' }, icon('loading', true), ' Looking for devices…');
    }
    if (adb.missing) {
      return el('div', { class: 'empty' }, el('strong', {}, 'ADB not found'), el('p', {}, adb.error),
        el('div', { class: 'links' }, link('Install Platform-Tools', 'installGuide'), link('Set ADB path', 'editAdbPath')));
    }
    if (adb.error) {
      return el('div', { class: 'empty' }, el('strong', {}, 'Devices could not be listed'), el('p', {}, adb.error),
        el('div', { class: 'links' }, link('Try again', 'refreshDevices'), link('Show log', 'showLog')));
    }
    if (devices.length === 0) {
      return el('div', { class: 'empty' }, el('strong', {}, 'No device connected'),
        el('ol', {},
          el('li', {}, 'Turn on USB debugging in the phone’s Developer options.'),
          el('li', {}, 'Connect the phone by USB, or connect it with Wireless debugging.'),
          el('li', {}, 'Accept the prompt on the phone.')),
        el('div', { class: 'links' }, link('Connect with Wi-Fi (no cable)', 'connectWireless')));
    }
    const cards = devices.map((device) => {
      const wifi = device.connection === 'wifi';
      const facts = [wifi ? 'Wi-Fi' : 'USB', device.androidVersion && `Android ${device.androidVersion}`].filter(Boolean).join(' · ');
      const identity = device.address && device.address !== device.id ? `${device.address} (${device.id})` : device.id;
      const selected = device.id === selectedId;
      return el('button', {
        class: 'device', role: 'radio', 'aria-checked': String(selected), 'data-key': device.id,
        onclick: () => send('selectDevice', { id: device.id }),
      },
      icon('device-mobile'),
      el('span', { class: 'device-body' },
        el('span', { class: 'device-title' }, el('span', { class: 'device-name' }, device.name),
          el('span', { class: `status${device.status === 'connected' ? '' : ' bad'}` }, device.statusLabel)),
        el('div', { class: 'muted' }, facts),
        el('div', { class: 'muted' }, identity),
        HINTS[device.status] && el('div', { class: 'hint' }, HINTS[device.status])));
    });
    const group = el('div', { role: 'radiogroup', 'aria-label': 'Device to capture' }, ...cards);
    return selectedId ? group : [group, el('p', { class: 'hint muted' }, 'Select the device to capture.')];
  }

  function renderHistory() {
    const { history, needsWorkspace, revealLabel } = state;
    if (needsWorkspace) {
      return el('div', { class: 'empty' }, el('p', {}, 'Captures are set to save in your project, but no project is open.'), el('div', { class: 'links' }, link('Open project', 'openWorkspace'), link('Change folder', 'editCaptureFolder')));
    }
    if (history.error) {
      return el('div', { class: 'empty' }, el('p', {}, history.error), el('div', { class: 'links' }, link('Change folder', 'editCaptureFolder')));
    }
    if (history.loading) {
      return el('p', { class: 'empty' }, icon('loading', true), ' Loading captures…');
    }
    if (history.items.length === 0) {
      return el('p', { class: 'empty' }, 'No captures yet. Screenshots and recordings will appear here.');
    }
    const action = (type, name, iconName, label) => el('button', {
      class: 'icon-button', title: label, 'aria-label': `${label}: ${name}`, 'data-key': `${type}:${name}`, onclick: () => send(type, { name }),
    }, icon(iconName));
    const rows = history.items.map((item) => {
      const type = item.kind === 'screenshot' ? 'PNG' : 'MP4';
      return el('li', { class: 'capture' },
        el('button', { class: 'capture-open', title: `Open ${item.name}`, 'data-key': `open:${item.name}`, onclick: () => send('openCapture', { name: item.name }) },
          icon(item.kind === 'screenshot' ? 'file-media' : 'device-camera-video'),
          el('span', { class: 'capture-text' }, el('span', {}, item.name), el('span', { class: 'muted' }, `${item.capturedLabel} · ${type} · ${item.sizeLabel}`))),
        el('span', { class: 'capture-actions' },
          item.kind === 'screenshot' && action('copyCapture', item.name, 'copy', 'Copy image'),
          action('revealCapture', item.name, 'folder', revealLabel),
          action('deleteCapture', item.name, 'trash', 'Delete')));
    });
    const list = el('ul', { class: 'list' }, ...rows);
    return history.total > history.items.length
      ? [list, el('p', { class: 'hint muted' }, `Showing the latest ${history.items.length} of ${history.total}. Open the folder to see all.`)]
      : list;
  }

  function renderSettings() {
    const { settings } = state;
    const row = (label, value, type) => el('button', { class: 'setting', title: `Change ${label.toLowerCase()}: ${value}`, 'data-key': type, onclick: () => send(type) },
      el('span', {}, label), el('span', { class: 'value' }, value), icon('edit'));
    return [
      row('Capture folder', settings.captureFolder, 'editCaptureFolder'),
      row('ADB executable', settings.adbPath === 'adb' ? 'Automatic' : settings.adbPath, 'editAdbPath'),
      row('Video bitrate', settings.bitRateLabel, 'editBitRate'),
      el('button', { class: 'setting', 'data-key': 'refreshDevices', onclick: () => send('refreshDevices') }, el('span', { class: 'value-label' }, 'Refresh device list'), el('span', { class: 'value' }), icon('refresh')),
    ];
  }

  function setButton(button, { iconName, spin, label, disabled, title }) {
    button.querySelector('.codicon').className = `codicon codicon-${iconName}${spin ? ' codicon-modifier-spin' : ''}`;
    button.querySelector('.label').textContent = label;
    button.disabled = disabled;
    button.title = title || '';
  }

  function renderActions() {
    const { devices, selectedId, recording, capturingScreenshot, needsWorkspace } = state;
    const selected = devices.find((device) => device.id === selectedId);
    const blocker = needsWorkspace ? 'Open a project or change the capture folder first'
      : devices.length === 0 ? 'Connect a device first'
        : !selected ? 'Select a device first'
          : selected.status !== 'connected' ? `The selected device is ${selected.statusLabel.toLowerCase()}` : '';

    setButton($('screenshot'), {
      iconName: capturingScreenshot ? 'loading' : 'device-camera', spin: capturingScreenshot,
      label: capturingScreenshot ? 'Capturing…' : 'Take Screenshot', disabled: capturingScreenshot || !!blocker, title: blocker,
    });

    const { phase } = recording;
    const record = $('record');
    const labels = { starting: 'Starting…', stopping: 'Stopping…', saving: 'Saving…' };
    record.classList.toggle('stop', phase === 'recording');
    record.classList.toggle('secondary', phase !== 'recording');
    if (phase === 'recording') {
      setButton(record, { iconName: 'debug-stop', label: 'Stop Recording', disabled: false });
    } else if (phase === 'idle') {
      setButton(record, { iconName: 'record', label: 'Start Recording', disabled: !!blocker, title: blocker });
    } else {
      setButton(record, { iconName: 'loading', spin: true, label: labels[phase], disabled: true });
    }
    $('recording-status').hidden = phase !== 'recording';
    $('recording-label').textContent = `Recording ${recording.deviceName || ''}`;
    recordingStartedAt = performance.now() - recording.elapsedMs;
    updateTimer();
  }

  function renderNotice() {
    const { notice } = state;
    if (!notice) {
      return [];
    }
    return el('div', { class: `message ${notice.kind}` }, icon(notice.kind === 'success' ? 'check' : 'error'), el('p', {}, notice.message),
      el('button', { class: 'icon-button', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => send('dismissNotice') }, icon('close')));
  }

  const clock = (ms) => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  };
  function updateTimer() {
    if (state && state.recording.phase === 'recording') {
      const { limitMs } = state.recording;
      $('timer').textContent = `${clock(Math.min(performance.now() - recordingStartedAt, limitMs))} / ${clock(limitMs)}`;
    }
  }
  setInterval(updateTimer, 250);

  function render() {
    $('adb-version').textContent = state.adb.version ? `ADB ${state.adb.version.split('-')[0]}` : '';
    const refresh = $('refresh-devices');
    refresh.disabled = state.refreshing;
    refresh.firstElementChild.classList.toggle('codicon-modifier-spin', state.refreshing);
    section('devices', [state.adb, state.devices, state.loadingDevices, state.selectedId], renderDevices);
    section('history', [state.history, state.needsWorkspace], renderHistory);
    section('settings', state.settings, renderSettings);
    section('notice', state.notice || null, renderNotice);
    renderActions();
  }

  $('refresh-devices').addEventListener('click', () => send('refreshDevices'));
  $('screenshot').addEventListener('click', () => send('takeScreenshot'));
  $('record').addEventListener('click', () => send(state && state.recording.phase === 'recording' ? 'stopRecording' : 'startRecording'));
  $('open-folder').addEventListener('click', () => send('openCapturesFolder'));
  $('refresh-history').addEventListener('click', () => send('refreshHistory'));
  $('open-settings').addEventListener('click', () => send('openSettings'));
  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'state') {
      state = event.data.state;
      render();
    }
  });
  send('ready');
})();
