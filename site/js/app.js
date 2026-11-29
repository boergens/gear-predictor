// What the views need from the shell, without importing main.js (which
// imports them). main.js fills these in at start-up.

export const app = {
  go(_tab, _params) {},
  rerender() {},
  user: null, // { id, email } once signed in
  signup: 'closed', // 'invite' | 'open' | 'closed': can accounts be created?
};
