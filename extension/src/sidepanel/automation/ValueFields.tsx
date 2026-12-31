// One field for each value a playbook asks for. The chat shows them too, so this file stays small.
import type { PlaybookVariable } from "../automation-types";

export type Values = Record<string, string>;
export const firstValues = (variables: PlaybookVariable[]): Values => Object.fromEntries(variables.map(v => [v.name, v.sensitive ? "" : v.defaultValue]));
/** Says what is still missing. A password may stay empty: the run then waits at the login page. */
export function missingValue(variables: PlaybookVariable[], values: Values): string | undefined {
  const missing = variables.find(v => v.required && !v.sensitive && !v.defaultValue.trim() && !values[v.name]?.trim());
  return missing && `‘${missing.label || missing.name}’ 값을 입력하세요.`;
}
export const given = (values: Values): Values => Object.fromEntries(Object.entries(values).filter(([, value]) => value));

export function ValueFields({ variables, values, change }: { variables: PlaybookVariable[]; values: Values; change: (values: Values) => void }) {
  return <>{variables.map(v => <label key={v.name}>
    <span>{v.label || v.name}</span>
    <input type={v.sensitive ? "password" : "text"} autoComplete="off" value={values[v.name] ?? ""} placeholder={v.sensitive ? "비워 두면 로그인 화면에서 기다립니다" : v.defaultValue}
      onChange={event => change({ ...values, [v.name]: event.target.value })} />
  </label>)}</>;
}
