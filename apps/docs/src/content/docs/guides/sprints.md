---
title: "Sprints and sprint fields"
description: "Plan and switch between sprints, add your own fields to them, and narrow boards and lists by those fields."
---
Each project has a **Sprints** tab. A sprint has a name, and optionally a goal, a start date
and an end date. It starts as planned, can be started (active) and completed, and a project
can have several active sprints at once. People who can write to the project create, edit,
start, complete and delete sprints. Everyone who can see the project can read them.

## Sprint fields

Sprints can carry fields of your own, for example which part of the product a sprint is
about, or who leads it. Workspace owners and admins define them on the **Sprint fields**
page (`/settings/sprint-fields`), linked in the sidebar and from each project's Sprints tab.

A field belongs to the whole workspace or to one project. Where a project has a field with
the same key as a workspace field, the project's field is the one its sprints use. The types
are text, number, date, person and choice list.

- Renaming an option of a choice list renames it on every sprint that has it.
- An option that sprints use can't be removed. Change those sprints first, or rename it.
- Deleting a field deletes its values. The page says how many sprints will lose one.

The sprint form shows the project's fields, and the sprint's page and the Sprints tab show
the values that are set.

## Switching between sprints

Pick a sprint in **Filter by sprint** above the issues (on a phone it is under **More
options**). The banner that opens has a sprint
dropdown, grouped Active, Planned and Completed, and one dropdown for each choice-list
field. Choosing a value opens the first active sprint that matches and offers only matching
sprints. Several choices combine. If no active sprint matches, the page says so and lists no
issues until you choose a sprint or clear the choices.

The Sprints tab has the same field dropdowns to narrow its list.

On both pages the sprint and the choices are in the address, so a copied link, a reload and
the Back button show the same view. Saved views don't store field choices.
