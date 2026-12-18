// jsdom has no layout, no file downloads and (depending on the version) no modal dialogs.
window.scrollTo = () => {};
URL.createObjectURL = () => 'blob:packet';
URL.revokeObjectURL = () => {};
HTMLDialogElement.prototype.showModal ??= function showModal() { this.open = true; };
HTMLDialogElement.prototype.close ??= function close() { this.open = false; this.dispatchEvent(new Event('close')); };
