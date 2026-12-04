import { createRouter, createWebHistory } from 'vue-router'
import LoginView from '../views/LoginView.vue'
import ProjectsView from '../views/ProjectsView.vue'
import ProjectDetailView from '../views/ProjectDetailView.vue'
import AnnotateView from '../views/AnnotateView.vue'
import UsersView from '../views/UsersView.vue'
import LabelsView from '../views/LabelsView.vue'
import DatasetsView from '../views/DatasetsView.vue'
import DatasetDetailView from '../views/DatasetDetailView.vue'
import TrainView from '../views/TrainView.vue'
import TasksView from '../views/TasksView.vue'
import ReviewView from '../views/ReviewView.vue'
import AboutView from '../views/AboutView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    { path: '/', name: 'projects', component: ProjectsView },
    { path: '/tasks', name: 'tasks', component: TasksView },
    { path: '/review', name: 'review', component: ReviewView },
    { path: '/projects/:id', name: 'project', component: ProjectDetailView },
    { path: '/projects/:id/annotate/:imageId?', name: 'annotate', component: AnnotateView },
    { path: '/users', name: 'users', component: UsersView },
    { path: '/labels', name: 'labels', component: LabelsView },
    { path: '/datasets', name: 'datasets', component: DatasetsView },
    { path: '/datasets/:id', name: 'dataset', component: DatasetDetailView },
    { path: '/train', name: 'train', component: TrainView },
    { path: '/about', name: 'about', component: AboutView },
  ],
})

router.beforeEach((to) => {
  if (to.meta.public) return true
  const token = localStorage.getItem('token')
  if (!token) return { name: 'login', query: { redirect: to.fullPath } }
  return true
})

export default router
