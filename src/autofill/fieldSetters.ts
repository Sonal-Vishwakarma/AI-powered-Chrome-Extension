/**
 * @deprecated The per-type fillers now live in
 * [autofillEngine.ts](src/autofill/autofillEngine.ts) so the engine, its event
 * sequence and the overwrite guard stay in one place. This thin re-export keeps
 * older import paths working.
 */
export {
  fillControl,
  fillControl as applyValue,
  fillTextInput,
  fillTextInput as setTextValue,
  fillSelect,
  fillSelect as setSelectValue,
  fillCombobox,
  fillCombobox as setAriaCombobox,
  fillRadioGroup,
  fillCheckbox,
  fillCheckbox as setCheckbox,
  fillDateField,
  hasExistingValue,
} from './autofillEngine';
