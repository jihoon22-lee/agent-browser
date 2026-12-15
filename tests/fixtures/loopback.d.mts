import type { Server } from "node:net";
export function browserPort(port:number): boolean;
export function listenLocal(server:Server, requested?:number):Promise<number>;
