// A review chip is shown while it has something to count, and always while
// its filter is active, so the filter can never become impossible to leave.
export function chipVisible(count: number, active: boolean): boolean {
  return count > 0 || active;
}
