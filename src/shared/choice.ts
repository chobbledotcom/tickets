// effects: pure
/** One choice in a dropdown or radio group: the stored value and the catalog
 * key of the label people see. */
export type ChoiceOption<Value extends string = string> = {
  value: Value;
  labelKey: string;
};
