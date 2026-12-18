import { createFileRoute } from "@tanstack/react-router";

import { ArtifactsLibraryPage } from "../components/artifacts/ArtifactsLibraryPage";

export const Route = createFileRoute("/_chat/artifacts")({
  component: ArtifactsLibraryPage,
});
