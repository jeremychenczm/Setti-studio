import { CATEGORIES, CATEGORY_ORDER, subcategoriesOf, type Category } from "@setti/contracts";
import { Field, Select } from "../ui";

/** The library's two-level category as two selects; picking a category resets the subcategory (or picks the only one). */
export function CategoryFields({ category, subcategory, onChange }: {
  category: Category | "";
  subcategory: string;
  onChange: (value: { category: Category; subcategory: string }) => void;
}) {
  const options = category ? subcategoriesOf(category) : [];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label="Category">
        <Select required value={category} onChange={(event) => {
          const next = event.target.value as Category;
          const subs = subcategoriesOf(next);
          onChange({ category: next, subcategory: subs.length === 1 ? subs[0]![0] : "" });
        }}>
          <option value="" disabled>Choose a category</option>
          {CATEGORY_ORDER.map((key) => <option key={key} value={key}>{CATEGORIES[key].label}</option>)}
        </Select>
      </Field>
      <Field label="Subcategory">
        <Select required disabled={!category} value={subcategory} onChange={(event) => onChange({ category: category as Category, subcategory: event.target.value })}>
          <option value="" disabled>{category ? "Choose a subcategory" : "Choose a category first"}</option>
          {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
      </Field>
    </div>
  );
}
