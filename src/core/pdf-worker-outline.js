import { outlinePort } from './outline-transport.js';

// Flatten deep outlines before structured clone; restore their public shape in outline.js.
export function installOutlineTransport(WorkerMessageHandler) {
  const createDocument = WorkerMessageHandler.createDocumentHandler;
  WorkerMessageHandler.createDocumentHandler = function (params, port) {
    return createDocument.call(this, params, outlinePort(port, params.docId));
  };
}
