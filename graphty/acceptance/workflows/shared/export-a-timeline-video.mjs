// The app cannot do this shared step yet: its one case is pending, and it turns on when the feature lands.
export default {
    id: "export-a-timeline-video",
    name: "Export a timeline video",
    cases: [
        {
            name: "Export a timeline video",
            pending: [
                {
                    step: 1,
                    action: "Record timeline playback as a video or an image sequence",
                    reason: "the app cannot record timeline playback",
                },
            ],
        },
    ],
};
