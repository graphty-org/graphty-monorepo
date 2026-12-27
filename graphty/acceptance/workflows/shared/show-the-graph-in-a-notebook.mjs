// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "show-the-graph-in-a-notebook",
    name: "Show the graph in a notebook",
    cases: [
        {
            name: "Show the graph in a notebook",
            pending: [
                {
                    step: 1,
                    action: "Show the graph in a Jupyter, Colab or R notebook",
                    reason: "there is no notebook widget or embedding for the graph",
                },
            ],
        },
    ],
};
