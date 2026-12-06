graph [
  directed 1
  node [
    id 0
    graphty_originalId "Genotype"
    name "Genotype"
    role "unobserved"
    time 0
    kind "chance"
  ]
  node [
    id 1
    graphty_originalId "Age"
    name "Age"
    role "adjusted"
    time 0
    kind "chance"
  ]
  node [
    id 2
    graphty_originalId "SES"
    name "SES"
    role "other"
    time 0
    kind "chance"
  ]
  node [
    id 3
    graphty_originalId "Smoking"
    name "Smoking"
    role "exposure"
    time 1
    kind "decision"
  ]
  node [
    id 4
    graphty_originalId "Diet"
    name "Diet"
    role "other"
    time 1
    kind "chance"
  ]
  node [
    id 5
    graphty_originalId "Tar"
    name "Tar"
    role "other"
    time 2
    kind "chance"
  ]
  node [
    id 6
    graphty_originalId "Cancer"
    name "Cancer"
    role "outcome"
    time 3
    kind "chance"
  ]
  node [
    id 7
    graphty_originalId "Cost"
    name "Cost"
    role "other"
    time 4
    kind "utility"
  ]
  edge [
    source 0
    target 3
    reversible "false"
  ]
  edge [
    source 0
    target 6
    reversible "false"
  ]
  edge [
    source 1
    target 3
    reversible "false"
  ]
  edge [
    source 1
    target 6
    reversible "false"
  ]
  edge [
    source 2
    target 3
    reversible "false"
  ]
  edge [
    source 2
    target 4
    reversible "true"
  ]
  edge [
    source 4
    target 6
    reversible "false"
  ]
  edge [
    source 3
    target 5
    reversible "true"
  ]
  edge [
    source 5
    target 6
    reversible "false"
  ]
  edge [
    source 6
    target 7
    reversible "false"
  ]
]
