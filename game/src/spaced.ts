/** `name` as words: `FreshApple` is `Fresh Apple`. */
export const spaced = (name:string):string => name.replace(/(?<=[a-z])(?=[A-Z])/g, ' ');
