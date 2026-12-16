import type React from "react";
import {
  SERVER_SETUP_BEATS as BEATS,
  SERVER_SETUP_TAKE,
} from "../shots/server-setup.beats.ts";
import { Edit, takeOf, type EditProps } from "./Edit.tsx";
import type { EditSpec } from "./edit.ts";

/**
 * The computer setup clip's edit (docs/pro/mobile-setup.md): the whole take at
 * the width the docs show it, which is the page at 2x. Scrolling between the
 * settings and the wait for the certificate play faster; every click plays at
 * real speed so each step reads.
 */
export const SERVER_SETUP_EDIT: EditSpec = {
  cuts: [
    { from: "start", to: BEATS.BIND_OPEN },
    { from: BEATS.BIND_OPEN, to: BEATS.HTTPS },
    { from: BEATS.HTTPS, to: BEATS.CERT },
    { from: BEATS.CERT, to: { beat: BEATS.CERT_DONE, offset: 0 }, rate: 1.5 },
    { from: BEATS.CERT_DONE, to: BEATS.RESTART },
    { from: BEATS.RESTART, to: BEATS.QR },
    { from: BEATS.QR, to: "end" },
    { hold: "end", seconds: 1.5 },
  ],
};

export const ServerSetup: React.FC<EditProps> = (props) => (
  <Edit
    spec={SERVER_SETUP_EDIT}
    timeline={takeOf(props, SERVER_SETUP_TAKE)}
  />
);
