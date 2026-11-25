import type { Milestone } from "@ted/shared";

export const milestones: Milestone[] = [
  { id: "m1", title: "Improve team delivery", quarter: "Example Q1", items: [
    { id: "ADO-101", title: "Agree delivery metrics", completed: true },
    { id: "ADO-102", title: "Review delivery workflow", completed: false },
    { id: "ADO-103", title: "Document improvements", completed: false },
  ] },
  { id: "m2", title: "Strengthen team knowledge", quarter: "Example Q1", items: [
    { id: "ADO-104", title: "Plan knowledge sharing", completed: true },
    { id: "ADO-105", title: "Run first session", completed: true },
  ] },
  { id: "m3", title: "Explore next initiative", quarter: "Example Q2", items: [] },
];
