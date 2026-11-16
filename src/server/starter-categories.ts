/** Optional starter template offered by onboarding (PRD 7). Editable; never force-seeded. */
export type StarterCategory = {
  name: string;
  type: "expense" | "income";
  color: string;
  children: readonly string[];
};

export const STARTER_CATEGORIES: readonly StarterCategory[] = [
  { name: "Housing", type: "expense", color: "#64748b", children: ["Rent", "Utilities", "Maintenance", "Internet"] },
  { name: "Groceries", type: "expense", color: "#22c55e", children: ["Supermarket", "Market"] },
  { name: "Dining out", type: "expense", color: "#f97316", children: ["Restaurants", "Coffee", "Takeaway"] },
  { name: "Transport", type: "expense", color: "#0ea5e9", children: ["Fuel", "Public transport", "Taxi", "Car service"] },
  { name: "Health", type: "expense", color: "#ef4444", children: ["Pharmacy", "Doctor", "Insurance"] },
  { name: "Personal", type: "expense", color: "#a855f7", children: ["Clothing", "Personal care", "Gifts"] },
  { name: "Entertainment", type: "expense", color: "#eab308", children: ["Streaming", "Events", "Hobbies"] },
  { name: "Subscriptions", type: "expense", color: "#6366f1", children: ["Software", "Memberships"] },
  { name: "Education", type: "expense", color: "#14b8a6", children: ["Courses", "Books"] },
  { name: "Fees and charges", type: "expense", color: "#94a3b8", children: ["Bank fees", "Interest"] },
  { name: "Salary", type: "income", color: "#10b981", children: [] },
  { name: "Freelance", type: "income", color: "#06b6d4", children: [] },
  { name: "Investments", type: "income", color: "#3b82f6", children: [] },
  { name: "Other income", type: "income", color: "#84cc16", children: [] },
];
